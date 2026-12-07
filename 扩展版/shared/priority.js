/* shared/priority.js —— 网页 MAIN world 键盘优先级守卫（document_start 注入）
 *
 * 为什么需要两个世界：
 *  Chrome 内容脚本默认运行在 isolated world，能看到同一份 DOM，但和网页脚本不共享
 *  事件监听器列表；在隔离世界里 stopImmediatePropagation() 是否能拦住网页监听器，
 *  不同站点 / 不同 Chrome 版本表现并不稳定（B 站播放器就有自己的数字键快捷逻辑）。
 *  所以这里在页面自己的 MAIN world 里、于 document_start 最早时刻包装 addEventListener：
 *  网页后续注册的 keydown / keyup / keypress 监听器都会被包一层，
 *  面板打开时该层直接返回，网页快捷键完全拿不到事件；面板关闭时原样放行，行为零改变。
 *
 * 与 content.js 的分工：
 *  - 本文件只负责「让网页的键盘监听让位」，不处理任何计时逻辑、不调用 chrome.* API。
 *  - content.js 仍在 isolated world 的 window 捕获阶段真正处理按键、手动把字符写进输入框。
 *  - 两个世界用 window.postMessage 同步面板开关状态（tag: cdx-priority / cdx-priority-ready）。
 *
 * 能力边界（写在选项页说明里）：扩展不能覆盖浏览器自身保留的快捷键（Ctrl+T / F5 等），
 * 也无法注入 chrome://、扩展商店等特殊页面；这些页面请直接点击扩展图标。
 */
(function () {
  'use strict';
  if (window.__CDX_PRIORITY_GUARD_V1__) return;
  window.__CDX_PRIORITY_GUARD_V1__ = true;

  var active = false;
  var KEY_EVENT = /^key(down|up|press)$/;
  var wrappers = typeof WeakMap === 'function' ? new WeakMap() : null;

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.tag !== 'cdx-priority') return;
    active = !!d.open;
  });

  var proto = window.EventTarget && window.EventTarget.prototype;
  if (proto && typeof proto.addEventListener === 'function' && wrappers) {
    var origAdd = proto.addEventListener;
    var origRemove = proto.removeEventListener;
    proto.addEventListener = function (type, fn, opts) {
      if (typeof type === 'string' && KEY_EVENT.test(type) && typeof fn === 'function' && !fn.__cdxGuard) {
        var wrapped = wrappers.get(fn);
        if (!wrapped) {
          wrapped = function () {
            if (active) return undefined;             // 面板打开：网页键盘快捷键整体让位
            return fn.apply(this, arguments);
          };
          wrapped.__cdxGuard = true;
          wrappers.set(fn, wrapped);
        }
        return origAdd.call(this, type, wrapped, opts);
      }
      return origAdd.call(this, type, fn, opts);
    };
    proto.removeEventListener = function (type, fn, opts) {
      if (typeof fn === 'function' && wrappers.has(fn)) fn = wrappers.get(fn);
      return origRemove.call(this, type, fn, opts);
    };
  }

  // 属性式监听（window.onkeydown = ...）也做同样的保护；页面锁定该属性时静默跳过
  ['onkeydown', 'onkeyup', 'onkeypress'].forEach(function (prop) {
    try {
      var raw = null;
      Object.defineProperty(window, prop, {
        configurable: true,
        get: function () { return raw; },
        set: function (fn) {
          raw = typeof fn === 'function'
            ? function () { if (active) return undefined; return fn.apply(this, arguments); }
            : fn;
        }
      });
    } catch (e) { /* 忽略 */ }
  });

  function announce() {
    try { window.postMessage({ tag: 'cdx-priority-ready' }, '*'); } catch (e) { /* 忽略 */ }
  }
  announce();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', announce, { once: true });
})();
