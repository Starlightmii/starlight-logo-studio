// Minimal bridge to the KernelSU WebUI JavaScript interface (window.ksu), bundled
// so the module makes no network requests. Same calling convention as the
// `kernelsu` npm package: ksu.exec(command, optionsJson, callbackName) and the
// manager calls window[callbackName](errno, stdout, stderr).
(function () {
  'use strict';
  let counter = 0;
  const has = () => typeof window.ksu !== 'undefined';

  function exec(command, options) {
    return new Promise((resolve, reject) => {
      if (!has()) { reject(new Error('Not running inside a KernelSU manager WebUI')); return; }
      const name = 'sls_exec_cb_' + Date.now() + '_' + (counter++);
      window[name] = (errno, stdout, stderr) => {
        delete window[name];
        resolve({ errno, stdout, stderr });
      };
      try {
        window.ksu.exec(command, JSON.stringify(options || {}), name);
      } catch (e) {
        delete window[name];
        reject(e);
      }
    });
  }

  function call(fn, ...args) {
    try { return has() && typeof window.ksu[fn] === 'function' ? window.ksu[fn](...args) : undefined; } catch (e) { return undefined; }
  }

  window.KSU = {
    available: has,
    exec,
    toast: (msg) => call('toast', String(msg)),
    fullScreen: (on) => call('fullScreen', !!on),
    moduleInfo: () => { try { return JSON.parse(call('moduleInfo') || 'null'); } catch (e) { return null; } },
  };
})();
