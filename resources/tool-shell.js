/* Shared presentation controls. Tool adapters keep validation and state local. */
(function () {
  "use strict";
  var adapter, scheduled = false, menuOpen = false, menuSignature = "", nav, progress, bar, hint, previous, primary, menu;
  function button(text, run, className) {
    var el = document.createElement("button"); el.type = "button"; el.textContent = text;
    el.className = className || "tool-ui-secondary"; el.onclick = run; return el;
  }
  function visible(el) { return !!el && !!el.getBoundingClientRect().height; }
  function closeMenu() { menuOpen = false; menu.hidden = true; nav.querySelector("button").setAttribute("aria-expanded", "false"); }
  function updateMenu(state) {
    var entries = [{ label: "工具介绍", run: adapter.home }].concat(adapter.steps ? adapter.steps() : [], adapter.more ? adapter.more(state) : [], [{ label: "重新开始", run: adapter.reset, danger: true }]);
    var signature = entries.map(function (entry) { return entry.label + ":" + !!entry.disabled; }).join("|");
    if (signature === menuSignature) return;
    menuSignature = signature; menu.replaceChildren();
    entries.forEach(function (entry) { var el = button(entry.label, function () { closeMenu(); entry.run(); update(); }, entry.danger ? "tool-ui-danger" : undefined); el.disabled = !!entry.disabled; menu.appendChild(el); });
  }
  function update() {
    scheduled = false; if (!adapter || !nav) return;
    var state = adapter.state(); document.body.dataset.toolView = state.view;
    progress.hidden = state.view === "welcome";
    progress.querySelector("strong").textContent = state.position || "";
    progress.querySelector("span").textContent = state.detail || "";
    bar.hidden = state.view === "welcome";
    previous.hidden = !state.previous;
    if (state.previous) { previous.textContent = state.previous.label || "上一步"; previous.onclick = function () { state.previous.run(); update(); }; }
    primary.hidden = !state.primary;
    if (state.primary) { primary.textContent = state.primary.label; primary.disabled = !!state.primary.disabled; primary.onclick = function () { state.primary.run(); update(); }; }
    hint.textContent = state.hint || ""; hint.hidden = !state.hint;
    var start = adapter.startButton && adapter.startButton();
    if (start && state.view === "welcome") start.textContent = adapter.hasProgress() ? "继续上次" : adapter.startLabel;
    if (menuOpen) updateMenu(state);
  }
  function schedule() { if (!scheduled) { scheduled = true; requestAnimationFrame(update); } }
  function register(options) {
    adapter = options;
    function mount() {
      nav = document.querySelector(".tool-shell-nav"); nav.classList.add("tool-ui");
      var title = nav.querySelector("span"); title.className = "tool-ui-title";
      [...nav.querySelectorAll("button")].forEach(function (el) { el.remove(); });
      nav.querySelector("a").textContent = "← 返回资源中心";
      var toggle = button("更多", function () { menuOpen = !menuOpen; menu.hidden = !menuOpen; toggle.setAttribute("aria-expanded", String(menuOpen)); if (menuOpen) { menuSignature = ""; updateMenu(adapter.state()); } });
      toggle.setAttribute("aria-expanded", "false"); toggle.setAttribute("aria-controls", "tool-ui-menu"); nav.appendChild(toggle);
      menu = document.createElement("div"); menu.id = "tool-ui-menu"; menu.className = "tool-ui-menu tool-ui"; menu.hidden = true; nav.appendChild(menu);
      progress = document.createElement("div"); progress.className = "tool-ui-position tool-ui"; progress.setAttribute("aria-live", "polite"); progress.innerHTML = "<strong></strong><span></span>"; nav.after(progress);
      bar = document.createElement("div"); bar.className = "tool-ui-actions tool-ui";
      previous = button("上一步", function () {}); primary = button("下一步", function () {}, "tool-ui-primary");
      hint = document.createElement("p"); hint.className = "tool-ui-hint"; hint.setAttribute("role", "status");
      bar.append(hint, previous, primary); document.body.appendChild(bar); document.body.classList.add("tool-ui-active");
      document.addEventListener("click", function (event) { if (!nav.contains(event.target)) closeMenu(); schedule(); });
      document.addEventListener("keydown", function (event) { if (event.key === "Escape" && menuOpen) { closeMenu(); toggle.focus(); } });
      document.addEventListener("input", function (event) { if (!event.target.closest(".tool-ui") && adapter.inputChanged) adapter.inputChanged(event); schedule(); });
      document.addEventListener("change", schedule);
      new MutationObserver(function (records) { if (records.some(function (record) { return !record.target.closest || !record.target.closest(".tool-ui, #tool-session-status"); })) schedule(); }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "disabled"] });
      if (window.visualViewport) {
        var adjustKeyboard = function () { var offset = Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop); document.documentElement.style.setProperty("--tool-keyboard-offset", offset > 120 ? offset + "px" : "0px"); };
        visualViewport.addEventListener("resize", adjustKeyboard); visualViewport.addEventListener("scroll", adjustKeyboard);
      }
      document.addEventListener("focusin", function (event) { if (/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) setTimeout(function () { if (document.activeElement === event.target) event.target.scrollIntoView({ block: "center", behavior: "smooth" }); }, 180); });
      update();
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
  }
  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function renderInlineMarkdown(escapedLine, options) {
    var codes = [];
    var s = String(escapedLine || "").replace(/`([^`\n]+)`/g, function (_, code) {
      codes.push('<code class="tool-md-code">' + code + "</code>");
      return "\u0000CODE" + (codes.length - 1) + "\u0000";
    });
    s = s.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|\/|\.\/)[^)\s]+)\)/g, function (_, label, url) {
      return '<a class="tool-md-link" href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
    });
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
    s = s.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
    s = s.replace(/(^|[^*\\])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
    if (options && options.highlightSymbols) {
      s = s
        .replace(/①|②|③/g, function (sym) { return '<strong style="color:var(--orange, #c2410c)">' + sym + "</strong>"; })
        .replace(/▓/g, '<span style="color:var(--orange, #f97316)">▓</span>')
        .replace(/▶/g, '<span style="color:var(--orange, #f97316);font-weight:700">▶</span>');
    }
    return s.replace(/\u0000CODE(\d+)\u0000/g, function (_, idx) { return codes[Number(idx)] || ""; });
  }
  function parseTableCells(line) {
    return line.replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (cell) { return cell.trim(); });
  }
  function isTableSeparator(cells) {
    if (!cells.length) return false;
    var joined = cells.join("|");
    return /^[\s:\-|]+$/.test(joined) && joined.indexOf("-") !== -1;
  }
  function renderMarkdown(text, options) {
    if (!text) return "";
    var opts = options || {};
    var lines = escapeHtml(String(text).replace(/\r\n?/g, "\n")).split("\n");
    var html = [];
    var i = 0;
    function headingStyle(level) {
      if (opts.headingColor && level >= 3) {
        return ' style="color:' + opts.headingColor + (opts.headingBorder ? ";padding-bottom:6px;border-bottom:2px solid " + opts.headingBorder : "") + '"';
      }
      return "";
    }
    while (i < lines.length) {
      var trimmed = lines[i].trim();
      if (!trimmed) { i++; continue; }
      if (/^```/.test(trimmed)) {
        var codeLines = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i].trim())) { codeLines.push(lines[i]); i++; }
        if (i < lines.length && /^```/.test(lines[i].trim())) i++;
        html.push('<pre class="tool-md-pre"><code>' + codeLines.join("\n") + "</code></pre>");
        continue;
      }
      if (trimmed.charAt(0) === "|" && trimmed.indexOf("|", 1) !== -1) {
        var rows = [];
        while (i < lines.length && lines[i].trim().charAt(0) === "|") {
          rows.push(parseTableCells(lines[i].trim()));
          i++;
        }
        if (rows.length >= 2 && isTableSeparator(rows[1])) {
          var ths = rows[0].map(function (cell) { return "<th>" + renderInlineMarkdown(cell, opts) + "</th>"; }).join("");
          var trs = rows.slice(2).map(function (row) {
            return "<tr>" + row.map(function (cell) { return "<td>" + renderInlineMarkdown(cell, opts) + "</td>"; }).join("") + "</tr>";
          }).join("");
          html.push('<div class="tool-md-table-wrap"><table class="tool-md-table"><thead><tr>' + ths + "</tr></thead><tbody>" + trs + "</tbody></table></div>");
          continue;
        }
        html.push('<p class="tool-md-p">' + rows.map(function (row) { return renderInlineMarkdown(row.join(" | "), opts); }).join("<br>") + "</p>");
        continue;
      }
      var heading = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (heading) {
        var level = heading[1].length;
        var tag = level <= 2 ? "h3" : "h4";
        html.push("<" + tag + ' class="tool-md-h' + (level <= 2 ? "3" : "4") + '"' + headingStyle(level) + ">" + renderInlineMarkdown(heading[2], opts) + "</" + tag + ">");
        i++;
        continue;
      }
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        html.push('<hr class="tool-md-hr">');
        i++;
        continue;
      }
      if (/^&gt;\s?/.test(trimmed)) {
        var quotes = [];
        while (i < lines.length && /^&gt;\s?/.test(lines[i].trim())) {
          quotes.push(renderInlineMarkdown(lines[i].trim().replace(/^&gt;\s?/, ""), opts));
          i++;
        }
        html.push('<blockquote class="tool-md-quote">' + quotes.join("<br>") + "</blockquote>");
        continue;
      }
      if (/^[-*•]\s+/.test(trimmed)) {
        var ulItems = [];
        while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
          ulItems.push("<li>" + renderInlineMarkdown(lines[i].trim().replace(/^[-*•]\s+/, ""), opts) + "</li>");
          i++;
        }
        html.push('<ul class="tool-md-list">' + ulItems.join("") + "</ul>");
        continue;
      }
      if (/^(?:\d+\.\s+|\d+[)）、]\s*)/.test(trimmed)) {
        var olItems = [];
        while (i < lines.length && /^(?:\d+\.\s+|\d+[)）、]\s*)/.test(lines[i].trim())) {
          olItems.push("<li>" + renderInlineMarkdown(lines[i].trim().replace(/^(?:\d+\.\s+|\d+[)）、]\s*)/, ""), opts) + "</li>");
          i++;
        }
        html.push('<ol class="tool-md-list">' + olItems.join("") + "</ol>");
        continue;
      }
      var para = [];
      while (i < lines.length) {
        var cur = lines[i].trim();
        if (!cur || /^```/.test(cur) || /^(#{1,6})\s+/.test(cur) || /^(?:---+|\*\*\*+|___+)$/.test(cur) || /^&gt;\s?/.test(cur) || /^[-*•]\s+/.test(cur) || /^(?:\d+\.\s+|\d+[)）、]\s*)/.test(cur) || (cur.charAt(0) === "|" && cur.indexOf("|", 1) !== -1)) break;
        para.push(renderInlineMarkdown(cur, opts));
        i++;
      }
      html.push('<p class="tool-md-p">' + para.join("<br>") + "</p>");
    }
    return html.join("");
  }
  function stripMarkdown(text) {
    return String(text == null ? "" : text)
      .replace(/\r\n?/g, "\n")
      .replace(/^```[^\n]*$/gm, "")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/^>\s?/gm, "")
      .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
      .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
      .replace(/__([^_\n]+?)__/g, "$1")
      .replace(/~~([^~\n]+?)~~/g, "$1")
      .replace(/`([^`\n]+)`/g, "$1")
      .replace(/(^|[^*\\])\*([^*\n]+?)\*(?!\*)/g, "$1$2")
      .trim();
  }
  window.XYVCToolUI = { message: function (text) { window.XYVCToolSession.notice(text, /已复制|已保存|已获得|已完成/.test(text) ? "info" : "error"); }, register: register, update: schedule, visible: visible, error: function (text, el) { window.XYVCToolSession.notice(text, "error"); if (el) { el.setAttribute("aria-invalid", "true"); el.focus(); } }, renderMarkdown: renderMarkdown, stripMarkdown: stripMarkdown };
})();
