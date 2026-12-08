'use strict';
// 让 node/mocha 下的 require('omega-pac') 解析到本仓源码
// （上游依赖 omega-pac 包，构建期由 browserify browser 字段映射；此处仅为单测服务）。
const path = require('path');
const Module = require('module');

const PAC_ENTRY = path.resolve(__dirname, '../src/omega-pac/index.coffee');
const TARGET_ENTRY = path.resolve(__dirname, '../src/omega-target/index.coffee');
const origResolve = Module._resolveFilename;

Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === 'omega-pac') {
    return PAC_ENTRY;
  }
  if (request === 'omega-target') {
    return TARGET_ENTRY;
  }
  return origResolve.apply(this, arguments);
};
