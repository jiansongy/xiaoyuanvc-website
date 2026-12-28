/**
 * 校园VC 官网 — main.js
 * IIFE pattern, no global variables
 * All DOM operations check element existence
 */
(function () {
  "use strict";

  function isAutomatedBrowser() {
    var nav = window.navigator;
    if (!nav) return false;
    if (nav.webdriver === true) return true;
    var ua = nav.userAgent || "";
    if (
      /HeadlessChrome|PhantomJS|Playwright|Puppeteer|Selenium|SlimerJS|Lighthouse|PageSpeed|GTmetrix|Pingdom|UptimeRobot|Bytespider|Googlebot|Bingbot|Baiduspider|YandexBot|DuckDuckBot|Slurp|Sogou|Exabot|facebookexternalhit|ia_archiver|SemrushBot|AhrefsBot|MJ12bot|DotBot|PetalBot|GPTBot|ClaudeBot|OAI-SearchBot|PerplexityBot|CCBot|Amazonbot|Applebot|DataForSeoBot|Seekport|BLEXBot/i.test(
        ua,
      )
    ) {
      return true;
    }
    if (window._phantom || window.__nightmare || window.callPhantom) return true;
    return false;
  }

  function initAnalytics() {
    if (
      window.location.hostname !== "xiaoyuanvc.com" &&
      window.location.hostname !== "www.xiaoyuanvc.com"
    ) {
      return;
    }
    if (isAutomatedBrowser()) return;
    if (typeof window.gtag === "function") return;

    // Ensure gtag/js is loaded on pages that rely on main.js (e.g. student/teacher/resources)
    if (!document.querySelector('script[src*="googletagmanager.com/gtag/js?id=G-LP5EB2HW33"]')) {
      var gaScript = document.createElement("script");
      gaScript.async = true;
      gaScript.src = "https://www.googletagmanager.com/gtag/js?id=G-LP5EB2HW33";
      document.head.appendChild(gaScript);
    }

    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      window.dataLayer.push(arguments);
    };

    window.gtag("js", new Date());
    window.gtag("config", "G-LP5EB2HW33");
  }

  // ---- Scroll Nav: transparent → blurred background ----
  function initNavScroll() {
    var nav = document.getElementById("nav");
    if (!nav) return;

    function onScroll() {
      if (window.scrollY > 50) {
        nav.classList.add("scrolled");
      } else {
        nav.classList.remove("scrolled");
      }
    }

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  // ---- Active nav link highlighting via IntersectionObserver ----
  function initNavHighlight() {
    var navLinks = document.querySelectorAll(".nav__link[data-section]");
    if (!navLinks.length) return;

    var sections = [];
    navLinks.forEach(function (link) {
      var id = link.getAttribute("data-section");
      var section = document.getElementById(id);
      if (section) {
        sections.push({ id: id, el: section });
      }
    });

    if (!sections.length) return;

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            navLinks.forEach(function (link) {
              link.classList.remove("active");
            });
            var activeLink = document.querySelector(
              '.nav__link[data-section="' + entry.target.id + '"]',
            );
            if (activeLink) {
              activeLink.classList.add("active");
            }
          }
        });
      },
      {
        rootMargin: "-40% 0px -55% 0px",
        threshold: 0,
      },
    );

    sections.forEach(function (s) {
      observer.observe(s.el);
    });
  }

  // ---- Smooth scroll for nav links ----
  function initSmoothScroll() {
    document.addEventListener("click", function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var link = e.target.closest('a[href^="#"]');
      if (!link) return;

      var targetId = link.getAttribute("href").slice(1);
      var target = document.getElementById(targetId);
      if (!target) return;

      e.preventDefault();
      var navHeight =
        parseInt(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--nav-height",
          ),
        ) || 72;

      window.scrollTo({
        top: target.offsetTop - navHeight,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
    });
  }

  // ---- Number counter animation ----
  function initCounters() {
    var counters = document.querySelectorAll("[data-target]");
    if (!counters.length) return;

    function animateCounter(el) {
      var target = parseInt(el.getAttribute("data-target"), 10);
      if (isNaN(target)) return;

      var suffix = el.getAttribute("data-suffix") || "";
      var duration = 2000;
      var startTime = null;

      function formatNumber(n) {
        if (n >= 10000) {
          return (n / 10000).toFixed(n % 10000 === 0 ? 0 : 1) + "万";
        }
        return n.toLocaleString("zh-CN");
      }

      function step(timestamp) {
        if (!startTime) startTime = timestamp;
        var progress = Math.min((timestamp - startTime) / duration, 1);
        // Ease out cubic
        var eased = 1 - Math.pow(1 - progress, 3);
        var current = Math.floor(eased * target);
        el.textContent = formatNumber(current) + suffix;

        if (progress < 1) {
          requestAnimationFrame(step);
        } else {
          el.textContent = formatNumber(target) + suffix;
        }
      }

      requestAnimationFrame(step);
    }

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            animateCounter(entry.target);
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.3 },
    );

    counters.forEach(function (c) {
      observer.observe(c);
    });
  }

  // ---- Scroll fade-in animation ----
  function initFadeIn() {
    var elements = document.querySelectorAll(".fade-in");
    if (!elements.length) return;

    // Check for reduced motion preference
    var prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    if (prefersReducedMotion) {
      elements.forEach(function (el) {
        el.classList.add("visible");
      });
      return;
    }

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            // Staggered animation for siblings
            var parent = entry.target.parentElement;
            if (parent) {
              var siblings = parent.querySelectorAll(".fade-in");
              var index = Array.prototype.indexOf.call(siblings, entry.target);
              var delay = Math.max(0, index) * 80;
              entry.target.style.transitionDelay = delay + "ms";
            }

            entry.target.classList.add("visible");
            observer.unobserve(entry.target);
          }
        });
      },
      {
        threshold: 0.1,
        rootMargin: "0px 0px -60px 0px",
      },
    );

    elements.forEach(function (el) {
      observer.observe(el);
    });
  }

  // ---- Mobile hamburger menu ----
  function initMobileMenu() {
    var hamburger = document.getElementById("navHamburger");
    var menu = document.getElementById("navMenu");
    var overlay = document.getElementById("navOverlay");
    if (!hamburger || !menu) return;

    var mobile = window.matchMedia("(max-width: 768px)");
    var menuOpen = false;
    hamburger.setAttribute("aria-controls", menu.id);

    function getTabStops() {
      return [hamburger].concat(
        Array.from(menu.querySelectorAll('a[href], button:not([disabled])')).filter(
          function (element) {
            return element.tabIndex >= 0 && element.getClientRects().length > 0 &&
              getComputedStyle(element).visibility === "visible";
          },
        ),
      );
    }

    function setMenuOpen(open) {
      menuOpen = open;
      hamburger.classList.toggle("open", open);
      hamburger.setAttribute("aria-expanded", String(open));
      hamburger.setAttribute("aria-label", open ? "关闭导航菜单" : "打开导航菜单");
      menu.classList.toggle("open", open);
      menu.inert = mobile.matches && !open;
      if (overlay) overlay.classList.toggle("open", open);
      document.body.classList.toggle("mobile-nav-lock", open);
    }

    function closeMenu() {
      hamburger.focus({ preventScroll: true });
      setMenuOpen(false);
    }

    function restoreViewportNavigation() {
      var focusWasInMenu = menu.contains(document.activeElement);
      var focusWasOnHamburger = document.activeElement === hamburger;
      if (mobile.matches && focusWasInMenu) hamburger.focus({ preventScroll: true });
      setMenuOpen(false);
      if (!mobile.matches && focusWasOnHamburger) {
        var firstLink = menu.querySelector("a[href]");
        if (firstLink) firstLink.focus({ preventScroll: true });
      }
    }

    hamburger.addEventListener("click", function () {
      if (!mobile.matches) return;
      if (menuOpen) {
        closeMenu();
      } else {
        setMenuOpen(true);
        var firstLink = getTabStops()[1];
        if (firstLink) firstLink.focus({ preventScroll: true });
      }
    });
    if (overlay) overlay.addEventListener("click", closeMenu);

    menu.addEventListener("click", function (event) {
      var link = event.target.closest("a[href]");
      if (!menuOpen || !link || event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      var samePage = link.origin === window.location.origin &&
        link.pathname === window.location.pathname && link.search === window.location.search;
      var target = samePage && link.hash ? document.getElementById(link.hash.slice(1)) : null;
      closeMenu();
      if (!target) return;
      if (!target.hasAttribute("tabindex") && target.tabIndex < 0) {
        target.setAttribute("tabindex", "-1");
        target.addEventListener("blur", function () { target.removeAttribute("tabindex"); }, { once: true });
      }
      target.focus({ preventScroll: true });
    });

    document.addEventListener("keydown", function (event) {
      if (!menuOpen || event.defaultPrevented || document.body.classList.contains("site-search-lock")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu();
      } else if (event.key === "Tab") {
        var stops = getTabStops();
        var current = stops.indexOf(document.activeElement);
        var boundary = event.shiftKey ? 0 : stops.length - 1;
        if (current === -1 || current === boundary) {
          event.preventDefault();
          stops[event.shiftKey ? stops.length - 1 : 0].focus();
        }
      }
    });

    mobile.addEventListener("change", restoreViewportNavigation);
    restoreViewportNavigation();
  }

  // ---- Auto-play video when scrolled into view ----
  function initVideoAutoplay() {
    var video = document.querySelector(".video__wrapper video");
    if (!video) return;

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            video.play();
          } else {
            video.pause();
          }
        });
      },
      { threshold: 0.4 },
    );

    observer.observe(video);
  }

  // ---- GA4 Key Event Tracking ----
  function initTracking() {
    if (typeof gtag !== "function") return;

    function eventLabel(link) {
      return (link.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    }

    function pathLabel(href) {
      try {
        return new URL(href, window.location.href).pathname;
      } catch (e) {
        return href;
      }
    }

    document.addEventListener("click", function (e) {
      var link = e.target.closest("a[href]");
      if (!link) return;

      var href = link.getAttribute("href") || "";
      var label = eventLabel(link);

      if (link.hasAttribute("data-analytics")) {
        gtag("event", link.getAttribute("data-analytics"), {
          link_label: link.getAttribute("data-analytics-label") || label,
          link_url: href,
        });
      }

      // /learn/ student center — most important conversion (same-domain after migration)
      if (href.indexOf("/learn/") !== -1) {
        var loc = "other";
        if (link.classList.contains("nav__cta")) loc = "nav";
        else if (link.closest(".hero")) loc = "hero";
        else if (link.closest(".cta-bar")) loc = "cta_bar";
        gtag("event", "learn_site_click", { button_location: loc });
      }

      // WeChat product links
      else if (href.indexOf("mp.weixin.qq.com") !== -1) {
        gtag("event", "wechat_click", { link_text: label });
      }

      // CSS site
      else if (href.indexOf("css.xiaoyuanvc.com") !== -1) {
        gtag("event", "css_site_click", {});
      }

      // Edu site (B-side)
      else if (href.indexOf("edu.xiaoyuanvc.com") !== -1) {
        gtag("event", "edu_site_click", {});
      }

      if (link.closest(".page-hero__actions") && document.body.classList.contains("has-dark-hero")) {
        gtag("event", "hero_hook_click", {
          link_text: label,
          page_path: window.location.pathname,
        });
      }

      if (link.closest(".navboard-cta")) {
        gtag("event", "navboard_click", {
          link_text: label,
          destination: href,
        });
      }

      if (link.closest(".partners")) {
        gtag("event", "partner_logo_click", {
          partner_name: label,
          destination: href,
        });
      }

      if (link.closest("#tools")) {
        gtag("event", "interactive_tool_click", {
          tool_name: label,
          destination_path: pathLabel(href),
        });
      }

      if (href === "#join-group") {
        gtag("event", "student_group_qr_click", {
          page_path: window.location.pathname,
        });
      }
    });

    // QR code view tracking — fire once when QR image scrolls into view
    var qrTargets = [
      { selector: ".contact__qr:nth-child(1) img", label: "official_account" },
      { selector: ".contact__qr:nth-child(2) img", label: "assistant" },
      { selector: ".contact__qr-row:nth-child(1) img", label: "official_account" },
      { selector: ".contact__qr-row:nth-child(2) img", label: "assistant" },
      { selector: ".bottom-cta-bar__qr img", label: "student_group" },
      { selector: ".founder-card__wechat-qr img", label: "founder_jason" },
    ];

    var qrObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            var label = entry.target.getAttribute("data-qr-label");
            if (label) {
              gtag("event", "qr_view", { qr_type: label });
            }
            qrObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.5 },
    );

    qrTargets.forEach(function (t) {
      var el = document.querySelector(t.selector);
      if (el) {
        el.setAttribute("data-qr-label", t.label);
        qrObserver.observe(el);
      }
    });
  }

  // ---- Init all modules on DOMContentLoaded ----
  document.addEventListener("DOMContentLoaded", function () {
    initAnalytics();
    initNavScroll();
    initNavHighlight();
    initSmoothScroll();
    initCounters();
    initFadeIn();
    initMobileMenu();
    initVideoAutoplay();
    initTracking();
  });
})();
