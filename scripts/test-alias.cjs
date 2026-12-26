/**
 * Resolves the `@/` import alias inside the compiled test tree.
 *
 * `tsc` emits the alias untouched, and the component tests (#78) compile
 * screens that import through it. `npm test` preloads this file
 * with `--require`, which the test runner forwards to every test process.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload, loaded before any loader runs */
const Module = require("node:module");
const path = require("node:path");

const root = path.resolve(__dirname, "..", ".test-dist");
const resolve = Module._resolveFilename;

Module._resolveFilename = function resolveWithAlias(request, ...rest) {
  const target = request.startsWith("@/") ? path.join(root, request.slice(2)) : request;
  return resolve.call(this, target, ...rest);
};
