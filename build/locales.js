'use strict';

const fs = require('fs');
const path = require('path');

function unescapePo(value) {
  return value.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (match, code) => {
    if (code[0] === 'u') return String.fromCharCode(parseInt(code.slice(1), 16));
    switch (code) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case '"': return '"';
      case '\\': return '\\';
      default: return code;
    }
  });
}

// Minimal PO parser: enough for the upstream omega-web.po files
// (single msgid/msgstr per entry, no contexts or plurals).
function parsePo(text) {
  const entries = [];
  let entry = null;
  let field = null;

  function commit() {
    if (entry && entry.msgid && entry.msgstr !== null && entry.msgstr !== '') {
      entries.push({ msgid: entry.msgid, msgstr: entry.msgstr });
    }
    entry = null;
    field = null;
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) { commit(); continue; }
    if (line.startsWith('#')) continue;

    let match = line.match(/^msgid\s+"(.*)"$/);
    if (match) {
      if (entry && entry.msgid !== null && entry.msgstr !== null) commit();
      entry = entry || { msgid: '', msgstr: null };
      entry.msgid = unescapePo(match[1]);
      field = 'msgid';
      continue;
    }

    match = line.match(/^msgstr\s+"(.*)"$/);
    if (match) {
      entry = entry || { msgid: '', msgstr: null };
      entry.msgstr = unescapePo(match[1]);
      field = 'msgstr';
      continue;
    }

    if (line.startsWith('msgctxt') || line.startsWith('msgid_plural') || line.startsWith('msgstr[')) {
      field = null;
      continue;
    }

    match = line.match(/^"(.*)"$/);
    if (match && entry && field) {
      const value = unescapePo(match[1]);
      if (field === 'msgid') entry.msgid += value;
      else if (field === 'msgstr') entry.msgstr = (entry.msgstr || '') + value;
    }
  }
  commit();
  return entries;
}

// Chrome/Firefox messages.json: $NAME$ becomes a placeholder bound to the
// next positional argument, matching po2json's chrome output format.
function toChromeMessage(message) {
  const placeholders = {};
  let count = 0;
  message.replace(/\$([A-Za-z0-9_@]+)\$/g, (match, name) => {
    if (!placeholders[name]) {
      count += 1;
      placeholders[name] = { content: '$' + count };
    }
    return match;
  });
  const result = { message };
  if (count > 0) result.placeholders = placeholders;
  return result;
}

function convertLocale(poFiles) {
  const messages = {};
  for (const poFile of poFiles) {
    for (const entry of parsePo(fs.readFileSync(poFile, 'utf8'))) {
      messages[entry.msgid] = toChromeMessage(entry.msgstr);
    }
  }
  return messages;
}

function listPoFiles(localeDir) {
  const result = [];
  const messagesDir = path.join(localeDir, 'LC_MESSAGES');
  if (!fs.existsSync(messagesDir)) return result;
  for (const name of fs.readdirSync(messagesDir)) {
    if (name.endsWith('.po')) result.push(path.join(messagesDir, name));
  }
  return result;
}

function buildLocales(sourceDir, targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  const report = [];
  for (const locale of fs.readdirSync(sourceDir)) {
    const localeDir = path.join(sourceDir, locale);
    if (!fs.statSync(localeDir).isDirectory()) continue;
    const poFiles = listPoFiles(localeDir);
    if (!poFiles.length) continue;
    const messages = convertLocale(poFiles);
    const keys = Object.keys(messages);
    if (!keys.length) continue;
    const outputDir = path.join(targetDir, locale);
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, 'messages.json'), JSON.stringify(messages, null, 2) + '\n');
    report.push(locale + ':' + keys.length);
  }

  // Manifest uses default_locale "en", while the upstream source locale is
  // en_US. Mirror it so __MSG_*__ always resolves.
  const englishSource = path.join(targetDir, 'en_US', 'messages.json');
  if (!fs.existsSync(path.join(targetDir, 'en', 'messages.json')) && fs.existsSync(englishSource)) {
    fs.mkdirSync(path.join(targetDir, 'en'), { recursive: true });
    fs.copyFileSync(englishSource, path.join(targetDir, 'en', 'messages.json'));
  }

  if (!fs.existsSync(path.join(targetDir, 'en', 'messages.json'))) {
    throw new Error('No en/en_US messages.json generated; default_locale would be missing');
  }
  return report;
}

module.exports = { buildLocales, parsePo, toChromeMessage };
