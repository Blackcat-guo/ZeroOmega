'use strict';
// t7（B1–B3）jsdom 验收测试共用脚手架：真实 Options 实例 + 可插桩的 chrome.runtime.sendMessage。
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const Options = require('../../src/omega-target/src/options');
const Storage = require('../../src/omega-target/src/storage');
const Log = require('../../src/omega-target/src/log');

const ROOT = path.join(__dirname, '..', '..');
const readFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function waitFor(predicate, message, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      try {
        if (predicate()) return resolve();
      } catch (error) {
        return reject(error);
      }
      if (Date.now() - started > timeout) return reject(new Error((message || 'waitFor') + ' (timeout)'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeOptions(extra) {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = Object.assign({
    schemaVersion: 3,
    '+proxy': {
      name: 'proxy',
      profileType: 'FixedProfile',
      fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 },
      bypassList: []
    },
    siteProxyRules: []
  }, extra || {});
  return opts;
}

function makeChrome(opts, hooks) {
  hooks = hooks || {};
  const handlers = hooks.handlers || {};
  return {
    runtime: {
      lastError: undefined,
      getManifest: () => ({ version: '3.5.3' }),
      openOptionsPage: () => {},
      sendMessage: (request, respond) => {
        const args = request.args || [];
        let task;
        if (Object.prototype.hasOwnProperty.call(handlers, request.method)) {
          task = Promise.resolve().then(() => handlers[request.method].apply(null, args));
        } else {
          task = Promise.resolve().then(() => opts[request.method].apply(opts, args));
        }
        task.then((result) => respond({ result })).catch((error) => respond({
          error: {
            message: error && error.message, name: error && error.name, code: error && error.code,
            ownerId: error && error.ownerId, args: error && error.args, errors: error && error.errors,
            line: error && error.line, reason: error && error.reason
          }
        }));
      }
    },
    tabs: {
      query: (query, respond) => respond([{ url: 'https://example.com/' }]),
      create: () => {}
    }
  };
}

function mount(htmlFile, jsFile, chrome, globals) {
  const dom = new JSDOM(readFile(htmlFile), {
    url: 'https://example.com/',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  dom.window.chrome = chrome;
  dom.window.confirm = () => true;
  Object.keys(globals || {}).forEach((key) => { dom.window[key] = globals[key]; });
  dom.window.eval(readFile(jsFile));
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  return dom;
}

function mountOptions(opts, hooks, globals) {
  return mount('ui/options.html', 'ui/options.js', makeChrome(opts, hooks), globals);
}

function click(dom, element) {
  if (!element) throw new Error('click: element missing');
  element.dispatchEvent(new dom.window.Event('click', { bubbles: true, cancelable: true }));
}

function change(dom, element, value) {
  if (!element) throw new Error('change: element missing');
  if (element.type === 'checkbox') element.checked = !!value;
  else if (value !== undefined) element.value = value;
  element.dispatchEvent(new dom.window.Event('change', { bubbles: true, cancelable: true }));
}

function input(dom, element, value) {
  if (!element) throw new Error('input: element missing');
  element.value = value;
  element.dispatchEvent(new dom.window.Event('input', { bubbles: true, cancelable: true }));
}

function showPane(dom, name) {
  const button = dom.window.document.querySelector('.nav-item[data-pane="' + name + '"]');
  click(dom, button);
  return button;
}

module.exports = { ROOT, readFile, waitFor, sleep, makeOptions, makeChrome, mount, mountOptions, click, change, input, showPane };
