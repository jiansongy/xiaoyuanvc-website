import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Script, createContext } from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tools = ["find-what-you-want", "find-your-idea", "rate-your-idea", "hard-tech-check", "entrecoach"];
for (const tool of tools) {
  const html = readFileSync(resolve(root, "dist/resources", `${tool}.html`), "utf8");
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=|application\/ld\+json/i.test(match[1])) continue;
    new Script(match[2], { filename: `${tool}.html` });
  }
  for (const shared of ["tool-session.js", "tool-shell.js"]) {
    assert.ok(html.includes(`src="./${shared}"`) || html.includes(`src="/resources/${shared}"`), `${tool}: shared ${shared} must load`);
  }
  assert.ok(html.includes("G-LP5EB2HW33"), `${tool}: GA4 measurement ID must be present`);
  const searchScript = '<script src="/assets/site-search.js" defer></script>';
  assert.equal(html.split(searchScript).length - 1, 1, `${tool}: search script must be injected once`);
  assert.ok(html.indexOf(searchScript) > html.lastIndexOf("printWin.document.write("), `${tool}: search script must not enter the print template`);
  console.log(`PASS ${tool}: built scripts parse and search injection is outside print template`);
}

for (const shared of ["tool-session.js", "tool-shell.js"]) {
  new Script(readFileSync(resolve(root, "dist/resources", shared), "utf8"), { filename: shared });
}
{
  const shellSource = readFileSync(resolve(root, "dist/resources/tool-shell.js"), "utf8");
  const scope = { window: {}, document: { readyState: "complete", addEventListener() {} } };
  new Script(shellSource, { filename: "tool-shell.js" }).runInContext(createContext(scope));
  const { renderMarkdown, stripMarkdown } = scope.window.XYVCToolUI;
  const rendered = renderMarkdown([
    "#### 四级标题",
    "包含 **加粗**、*斜体*、`行内代码` 与 ~~删除线~~，以及 [链接](https://xiaoyuanvc.com) 和 [恶意](javascript:alert(1))。",
    "> 引用提示",
    "---",
    "1. 第一条 8.9 元",
    "2. 第二条",
    "| 方案 | 成本 |",
    "| --- | --- |",
    "| 表单 | 低 |",
    "```",
    "<script>alert(1)</script>",
    "```",
  ].join("\n"));
  assert.match(rendered, /<h4 class="tool-md-h4">四级标题<\/h4>/);
  assert.match(rendered, /<strong>加粗<\/strong>/);
  assert.match(rendered, /<em>斜体<\/em>/);
  assert.match(rendered, /<code class="tool-md-code">行内代码<\/code>/);
  assert.match(rendered, /<del>删除线<\/del>/);
  assert.match(rendered, /<a class="tool-md-link" href="https:\/\/xiaoyuanvc\.com"/);
  assert.doesNotMatch(rendered, /href="javascript:/);
  assert.match(rendered, /<blockquote class="tool-md-quote">引用提示<\/blockquote>/);
  assert.match(rendered, /<hr class="tool-md-hr">/);
  assert.match(rendered, /<ol class="tool-md-list"><li>第一条 8\.9 元<\/li><li>第二条<\/li><\/ol>/);
  assert.match(rendered, /<table class="tool-md-table">.*<th>方案<\/th>.*<td>表单<\/td>/);
  assert.match(rendered, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(rendered, /####|\*\*|```/);
  assert.equal(stripMarkdown("### **标题**：`测试`"), "标题：测试");
}
console.log("PASS shared tool session, shell scripts and Markdown renderer checks");

const redirectRules = readFileSync(resolve(root, "_redirects"), "utf8");
const originSync = readFileSync(resolve(root, "scripts/xyvc-sync.sh"), "utf8");
for (const tool of tools) {
  assert.ok(redirectRules.includes(`/resources/${tool}/ /resources/${tool} 301`));
  assert.ok(originSync.includes(`location = /resources/${tool}/ { return 301 /resources/${tool}$is_args$args; }`));
}
console.log("PASS five trailing-slash links normalize on both origins and retain query parameters");
