// Performance & Virtualization regression tests for large documents:
// 1. TyporaImage viewport IntersectionObserver virtualization, max-4 concurrency cap,
//    LIFO viewport-first priority, 48-image LRU bitmap eviction with height lock, lazy hover DOM,
//    ensureAllImagesLoaded/releaseAllImagesHold, and zero-leak destroy cleanup (600 images).
// 2. KaTeX LRU cache hit speed & bounded size.
// 3. TyporaCodeBlock true incremental DecorationSet update (O(1) on non-code edits + AttrStep language change).
// 4. Synthetic huge-document (600 images, 300 headings, 100 formulas, 50 code blocks) parser benchmark.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { getSchema } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { TyporaCodeBlock } from '../src/editor/extensions/CodeBlockView.js';
import { renderKatexCached, hasCachedKatex } from '../src/editor/mathCache.js';
import { markdownToHtml } from '../src/markdown/parser.js';

let passed = 0;
function pass(label) {
  passed++;
  console.log(`PASS: ${label}`);
}

// ==================== 1. TyporaImage 600-Image Virtualization & Eviction Test ====================
{
  const observerInstances = [];
  class MockClassList {
    constructor() { this.set = new Set(); }
    add(...c) { c.forEach((x) => this.set.add(x)); }
    remove(...c) { c.forEach((x) => this.set.delete(x)); }
    toggle(c, force) {
      if (force === undefined) { if (this.set.has(c)) this.set.delete(c); else this.set.add(c); }
      else if (force) this.set.add(c); else this.set.delete(c);
    }
    contains(c) { return this.set.has(c); }
  }
  class MockElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.classList = new MockClassList();
      this.listeners = new Map();
      this.isConnected = true;
      this.naturalWidth = 1200;
      this.naturalHeight = 800;
      this._src = '';
    }
    set className(v) { this._className = v; }
    get className() { return this._className || ''; }
    set src(v) { this._src = v; this.attributes.set('src', v); }
    get src() { return this._src; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'src') this._src = String(v); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); if (k === 'src') this._src = ''; }
    appendChild(child) { this.children.push(child); return child; }
    contains(t) { return t === this || this.children.some((c) => c.contains?.(t)); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, evt = {}) {
      for (const fn of this.listeners.get(type) || []) fn(evt);
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (el) => {
        for (const c of el.children) {
          if (sel === 'button' && c.tagName === 'BUTTON') out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    getBoundingClientRect() {
      return { width: 640, height: 420 };
    }
    decode() {
      return Promise.resolve();
    }
  }

  class MockIntersectionObserver {
    constructor(cb, opts) {
      this.cb = cb;
      this.opts = opts;
      this.observed = new Set();
      observerInstances.push(this);
    }
    observe(el) { this.observed.add(el); }
    unobserve(el) { this.observed.delete(el); }
    disconnect() { this.observed.clear(); }
    trigger(entries) { this.cb(entries, this); }
  }

  const scroller = new MockElement('div');
  globalThis.document = {
    createElement: (tag) => new MockElement(tag),
    getElementById: (id) => (id === 'editor-scroller' ? scroller : null)
  };
  globalThis.window = { dispatchEvent() {} };
  globalThis.IntersectionObserver = MockIntersectionObserver;

  const {
    TyporaImage,
    setCurrentDocumentDir,
    ensureAllImagesLoaded,
    releaseAllImagesHold,
    getImagePoolStats
  } = await import('../src/editor/extensions/TyporaImage.js');

  setCurrentDocumentDir('C:\\notes\\digital.md');
  const nodeViewFactory = TyporaImage.config.addNodeView.call({});
  const fakeEditor = { commands: { setNodeSelection() {}, focus() {} }, state: { doc: { nodeAt: () => null }, tr: {} }, view: { dispatch() {} } };

  // Mount 600 image views simultaneously (simulating opening a 600-screenshot note)
  const tMount0 = performance.now();
  const views = [];
  for (let i = 0; i < 600; i++) {
    const node = { type: { name: 'image' }, attrs: { src: `assets/img-${i}.png`, alt: '' }, nodeSize: 1 };
    views.push(nodeViewFactory({ node, editor: fakeEditor, getPos: () => i }));
  }
  const tMount1 = performance.now();

  assert.equal(getImagePoolStats().activeViews, 600);
  // Zero images should eagerly start loading before viewport intersection!
  assert.equal(getImagePoolStats().loading, 0);
  assert.equal(getImagePoolStats().loadedInMemory, 0);
  assert.equal(views[0].dom.children.length, 1, 'Lazy hover controls: only <img> child created upfront');
  assert.equal(views[0].dom.dataset.imgState, 'pending');
  assert.ok(tMount1 - tMount0 < 200, `600 image NodeViews mounted in ${(tMount1 - tMount0).toFixed(1)}ms`);

  // Hovering an image lazily creates resize handle + 6-button zoom bar
  views[0].dom.dispatch('mouseenter');
  assert.equal(views[0].dom.children.length, 3);
  assert.equal(views[0].dom.querySelectorAll('button').length, 6);

  // Trigger viewport intersection on 12 images at once -> concurrency MUST cap at 4!
  const obs = observerInstances[0];
  obs.trigger(views.slice(0, 12).map((v) => ({ target: v.dom, isIntersecting: true })));
  assert.equal(getImagePoolStats().loading, 4);
  assert.equal(getImagePoolStats().queued, 8);

  // Scrolling queued images 8..11 out of viewport while queued removes them from queue!
  obs.trigger(views.slice(8, 12).map((v) => ({ target: v.dom, isIntersecting: false })));
  assert.equal(getImagePoolStats().queued, 4);

  // Simulate completing loads across 70 scrolled-past images -> LRU eviction keeps memory <= 48!
  const finishLoadingImages = async () => {
    for (let safety = 0; safety < 200; safety++) {
      let progressed = false;
      for (const v of views) {
        const imgEl = v.dom.children[0];
        if (v.dom.dataset.imgState === 'loading' && typeof imgEl.onload === 'function') {
          imgEl.onload();
          progressed = true;
        }
      }
      await Promise.resolve();
      await Promise.resolve();
      if (!progressed && getImagePoolStats().loading === 0) break;
    }
  };

  // Clear remaining from first batch
  await finishLoadingImages();
  obs.trigger(views.slice(0, 12).map((v) => ({ target: v.dom, isIntersecting: false })));

  // Scroll through 70 images in windows of 10
  for (let start = 12; start < 82; start += 10) {
    const batch = views.slice(start, start + 10);
    obs.trigger(batch.map((v) => ({ target: v.dom, isIntersecting: true })));
    await finishLoadingImages();
    obs.trigger(batch.map((v) => ({ target: v.dom, isIntersecting: false })));
  }

  const afterScrollStats = getImagePoolStats();
  assert.ok(afterScrollStats.loadedInMemory <= 48, `Loaded bitmap budget must stay <= 48 (got ${afterScrollStats.loadedInMemory})`);

  // Verify evicted images locked their exact pixel height and cleared img.src to release bitmap RAM
  const evictedView = views.find((v) => v.dom.dataset.imgState === 'evicted');
  assert.ok(evictedView, 'Expected older off-screen images to be evicted');
  assert.equal(evictedView.dom.children[0].src, '');
  assert.equal(evictedView.dom.style.minHeight, '420px');

  // Re-entering viewport on an evicted image reloads it cleanly
  obs.trigger([{ target: evictedView.dom, isIntersecting: true }]);
  await finishLoadingImages();
  assert.equal(evictedView.dom.dataset.imgState, 'loaded');
  assert.ok(evictedView.dom.children[0].src.startsWith('marky-local://'));
  obs.trigger([{ target: evictedView.dom, isIntersecting: false }]);

  // Verify ensureAllImagesLoaded() survives isIntersecting:false during export/print and release() restores budget
  const pendingSubset = views.slice(82, 94);
  const holdPromise = ensureAllImagesLoaded({ timeoutMs: 2000 });
  // Simulate IntersectionObserver firing isIntersecting:false while queued under hold
  obs.trigger(pendingSubset.map((v) => ({ target: v.dom, isIntersecting: false })));
  await finishLoadingImages();
  const releaseHold = await holdPromise;
  assert.equal(pendingSubset[pendingSubset.length - 1].dom.dataset.imgState, 'loaded');
  assert.ok(getImagePoolStats().loadedInMemory > 48, 'Hold suspends eviction during PDF/Print');
  releaseHold();
  assert.ok(getImagePoolStats().loadedInMemory <= 48, 'Releasing hold re-enforces <=48 bitmap budget');

  // Destroy all 600 views -> verify zero leaks
  for (const v of views) v.destroy();
  const finalStats = getImagePoolStats();
  assert.equal(finalStats.activeViews, 0);
  assert.equal(finalStats.loadedInMemory, 0);
  assert.equal(finalStats.loading, 0);
  assert.equal(finalStats.queued, 0);

  delete globalThis.IntersectionObserver;
  delete globalThis.document;
  delete globalThis.window;
  pass('TyporaImage virtualizes 600 images with max-4 concurrency, <=48 bitmap LRU budget, height lock & zero leaks');
}

// ==================== 2. KaTeX LRU Cache Test ====================
{
  const html1 = renderKatexCached('D_0 = Q_0 \\oplus E', true);
  assert.equal(hasCachedKatex('D_0 = Q_0 \\oplus E', true), true);
  assert.equal(hasCachedKatex('D_0 = Q_0 \\oplus E', false), false);
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) {
    assert.equal(renderKatexCached('D_0 = Q_0 \\oplus E', true), html1);
  }
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 30, `1000 cached KaTeX lookups took ${elapsed.toFixed(2)}ms`);
  pass(`KaTeX LRU cache served 1000 repeated lookups in ${elapsed.toFixed(2)}ms`);
}

// ==================== 3. True Incremental CodeBlock Highlighting Test ====================
{
  const schema = getSchema([
    StarterKit.configure({ codeBlock: false }),
    TyporaCodeBlock
  ]);
  const plugins = TyporaCodeBlock.config.addProseMirrorPlugins.call({});
  const blocks = [schema.node('paragraph', null, [schema.text('intro')])];
  for (let i = 0; i < 120; i++) {
    blocks.push(
      schema.node('codeBlock', { language: 'javascript' }, [
        schema.text(`function fn${i}(x) {\n  const y = x + ${i};\n  return y * 2;\n}`)
      ])
    );
  }
  let state = EditorState.create({
    doc: schema.node('doc', null, blocks),
    schema,
    plugins
  });
  const plugin = plugins[0];
  const initialDecoCount = plugin.getState(state).find().length;
  assert.ok(initialDecoCount > 300, 'Expected highlight decorations across 120 code blocks');

  // 50 keystrokes in a regular paragraph (unrelated to any codeBlock) must be O(1) fast!
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) {
    state = state.apply(state.tr.insertText('a', 1));
  }
  const elapsed = performance.now() - t0;
  assert.equal(plugin.getState(state).find().length, initialDecoCount);
  assert.ok(elapsed < 80, `50 paragraph edits in 120-codeblock doc took ${elapsed.toFixed(2)}ms`);

  // Changing a codeBlock's language via setNodeMarkup (AttrStep) MUST update its decorations!
  const firstCodeBlockPos = state.doc.child(0).nodeSize;
  const cbNode = state.doc.nodeAt(firstCodeBlockPos);
  const beforeBlockDecos = plugin.getState(state).find(firstCodeBlockPos, firstCodeBlockPos + cbNode.nodeSize).length;
  assert.ok(beforeBlockDecos > 0);

  state = state.apply(state.tr.setNodeMarkup(firstCodeBlockPos, undefined, { language: 'text', info: 'text' }));
  const afterPlainDecos = plugin.getState(state).find(firstCodeBlockPos, firstCodeBlockPos + state.doc.nodeAt(firstCodeBlockPos).nodeSize).length;
  assert.equal(afterPlainDecos, 0, 'Switching codeBlock to plain text clears its highlight decorations');

  state = state.apply(state.tr.setNodeMarkup(firstCodeBlockPos, undefined, { language: 'javascript', info: 'javascript' }));
  const afterJsDecos = plugin.getState(state).find(firstCodeBlockPos, firstCodeBlockPos + state.doc.nodeAt(firstCodeBlockPos).nodeSize).length;
  assert.equal(afterJsDecos, beforeBlockDecos, 'Switching codeBlock back to javascript restores highlight decorations');

  // P0 #2 regression: converting codeBlock to paragraph/heading or joining into paragraph strips stale .hljs-* spans!
  {
    const tinyDoc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('hi')]),
      schema.node('codeBlock', { language: 'javascript' }, [schema.text('const x = 1;')])
    ]);
    let s1 = EditorState.create({ doc: tinyDoc, schema, plugins });
    const cbPos = s1.doc.child(0).nodeSize;
    assert.ok(plugin.getState(s1).find(cbPos, cbPos + s1.doc.child(1).nodeSize).length > 0);
    // Convert codeBlock -> paragraph via setBlockType
    s1 = s1.apply(s1.tr.setBlockType(cbPos + 1, cbPos + 1, schema.nodes.paragraph));
    assert.equal(plugin.getState(s1).find().length, 0, 'Converting codeBlock to paragraph leaves zero stale hljs decorations');

    // Join codeBlock into preceding paragraph (simulating Backspace at start of codeBlock)
    let s2 = EditorState.create({ doc: tinyDoc, schema, plugins });
    s2 = s2.apply(s2.tr.delete(cbPos - 1, cbPos + 1));
    assert.equal(plugin.getState(s2).find().length, 0, 'Joining codeBlock into paragraph leaves zero stale hljs decorations');

    // P2 #6 regression: AttrStep + insert at pos 0 follows shifted codeBlock (+1 mapping bias)
    let s3 = EditorState.create({
      doc: schema.node('doc', null, [schema.node('codeBlock', { language: 'javascript' }, [schema.text('const x = 1;')])]),
      schema,
      plugins
    });
    assert.ok(plugin.getState(s3).find().length > 0);
    s3 = s3.apply(s3.tr.setNodeAttribute(0, 'language', 'text').insert(0, schema.node('paragraph')));
    assert.equal(plugin.getState(s3).find().length, 0, 'AttrStep + insert@0 clears highlight on shifted codeBlock');
  }
  pass(`TyporaCodeBlock incremental highlight: 50 edits across 120 blocks in ${elapsed.toFixed(2)}ms + AttrStep/convert/join verified`);
}

// ==================== 4. Synthetic Huge Document Parser Benchmark ====================
{
  const chunks = [];
  for (let i = 1; i <= 300; i++) {
    chunks.push(`## 第 ${i} 节 知识点\n`);
    chunks.push(`正文内容 $D_${i} = Q_${i} \\oplus E$ 以及重点说明。\n`);
    chunks.push(`![fig-${i}](assets/fig-${i}.png)\n`);
    chunks.push(`![fig-${i}b](assets/fig-${i}b.png)\n`);
    if (i % 6 === 0) {
      chunks.push('```js\nconst val = ' + i + ';\n```\n');
    }
  }
  const bigMd = chunks.join('\n');
  const t0 = performance.now();
  const { html } = markdownToHtml(bigMd);
  const ms = performance.now() - t0;
  assert.ok(html.length > 50000);
  assert.ok(ms < 400, `Huge markdown parse took ${ms.toFixed(1)}ms`);
  pass(`Synthetic huge doc (600 images, 300 headings, 300 formulas, 50 code blocks) parsed in ${ms.toFixed(1)}ms`);
}

console.log(`ALL ${passed} PERFORMANCE & VIRTUALIZATION TESTS PASSED!`);
