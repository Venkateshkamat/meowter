import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { buildBreakHtml, makeNonce } from '../../html';

describe('buildBreakHtml', () => {
  const nonce = makeNonce();
  const html = buildBreakHtml({
    cspSource: 'vscode-resource:',
    nonce,
    scriptUri: 'vscode-resource:/cats.js',
    styleUri: 'vscode-resource:/cats.css',
    catCount: 12,
    styles: ['climber', 'yarnChaser']
  });

  it('has no button and no pause text', () => {
    assert.ok(!/<button/i.test(html));
    assert.ok(!html.includes('I took a break'));
    assert.ok(!html.includes('id="pause"'));
    assert.ok(!html.includes('class="overlay"'));
  });
  it('uses a strict nonce-based CSP with no network', () => {
    assert.ok(html.includes(`script-src 'nonce-${nonce}'`));
    assert.ok(html.includes(`default-src 'none'`));
    assert.ok(!html.includes('unsafe-inline'));
    assert.ok(!/https?:\/\//.test(html));
    assert.ok(html.includes(`<script nonce="${nonce}"`));
  });
  it('has no heading', () => {
    assert.ok(!/<h[1-6]/.test(html));
    assert.ok(!html.includes('Time for a break'));
  });
  it('passes the cat count', () => {
    assert.ok(html.includes('data-cat-count="12"'));
  });
  it('passes the enabled styles', () => {
    assert.ok(html.includes('data-styles="climber,yarnChaser"'));
  });
  it('asks for the cats unless the break is the visitor\'s', () => {
    assert.ok(!html.includes('data-visitor'));
    const visitor = buildBreakHtml({ cspSource: 'vscode-resource:', nonce, scriptUri: 'x.js', styleUri: 'x.css', catCount: 12, styles: ['climber'], visitor: true });
    assert.ok(visitor.includes('data-visitor="1"'));
    assert.ok(visitor.includes('data-cat-count="12"'), 'the settings still travel with the page');
  });
  it('says nothing about beckoning unless a test asks for it', () => {
    assert.ok(!html.includes('data-beckon'));
    const forced = buildBreakHtml({ cspSource: 'vscode-resource:', nonce, scriptUri: 'x.js', styleUri: 'x.css', catCount: 12, styles: ['wanderer'], beckon: true });
    assert.ok(forced.includes('data-beckon="1"'));
    assert.ok(!buildBreakHtml({ cspSource: 'vscode-resource:', nonce, scriptUri: 'x.js', styleUri: 'x.css', catCount: 12, styles: ['wanderer'], beckon: false }).includes('data-beckon'));
  });
  it('generates distinct nonces', () => {
    assert.notStrictEqual(makeNonce(), makeNonce());
  });
  it('has no background of its own', () => {
    assert.ok(!/background/i.test(html.replace(/<link[^>]*>/g, '')));
  });
});

describe('cats.css', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../../../media/cats.css'), 'utf8');
  it('lets the editor background show through', () => {
    assert.ok(/html, body \{[^}]*background: transparent/.test(css));
    assert.ok(!/gradient\(/.test(css), 'no page-wide gradient');
    assert.ok(!/#stage \{[^}]*background/.test(css));
  });
  it('scales the pixel art with nearest-neighbour rendering', () => {
    assert.ok(/\.cat,\s*\.ball \{[^}]*image-rendering: pixelated/.test(css));
  });
  it('has no pause button styling', () => {
    assert.ok(!css.includes('#pause'));
    assert.ok(!css.includes('.overlay'));
    assert.ok(!/button/i.test(css));
  });
});
