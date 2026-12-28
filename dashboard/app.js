/* ==========================================================================
   Smart TV Dashboard (Windows 10) — Frontend Logic
   Zero-compile Vanilla JS:
   - Loads apps dynamically from /api/apps (config/apps.json)
   - Triggers Microsoft Edge App Mode via POST /launch/{app_id}
   - Integrated HLS Live TV player (hls.js) reading /api/channels (channels.m3u)
   - Full mouse & keyboard controls (F, double-click, Space, M, Esc, [/])
   ========================================================================== */

(() => {
  "use strict";

  // Allow running from FastAPI (http://localhost:8000) or external Madify origin
  const API_BASE =
    window.location.protocol.startsWith("http") && window.location.host
      ? window.location.origin
      : "http://localhost:8000";

  const QUALITY_STORAGE_KEY = "smarttv_preferred_quality";
  const PLAYLIST_URL_KEY = "smarttv_playlist_url";
  const EPG_URL_KEY = "smarttv_epg_url";
  const COMBINE_PLAYLIST_KEY = "smarttv_combine_playlists";
  const CHANNEL_RENDER_CHUNK = 200;

  function loadStorage(key, fallback = "") {
    try {
      return window.localStorage.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      const str = String(value || "").trim();
      if (str) {
        window.localStorage.setItem(key, str);
      } else {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
  }

  function loadPreferredQuality() {
    return loadStorage(QUALITY_STORAGE_KEY, "auto");
  }

  function savePreferredQuality(value) {
    saveStorage(QUALITY_STORAGE_KEY, value);
  }

  const state = {
    apps: [],
    settings: {},
    channels: [],
    groups: [],
    selectedGroup: "Semua",
    searchQuery: "",
    visibleChannelLimit: CHANNEL_RENDER_CHUNK,
    activeChannelId: null,
    channelStatuses: {}, // channelId -> 'live' | 'loading' | 'error'
    useProxy: false,
    hls: null,
    qualityLevels: [],
    selectedQualityLevel: -1, // -1 = Auto
    currentPlayingHeight: null,
    preferredQuality: loadPreferredQuality(), // "auto" or height string e.g. "720", "480", "1080"
    playlistUrl: loadStorage(PLAYLIST_URL_KEY, ""),
    combinePlaylists: loadStorage(COMBINE_PLAYLIST_KEY, "true") !== "false",
    epgUrl: loadStorage(EPG_URL_KEY, ""),
    detectedEpgUrl: "",
    localEpgAvailable: false,
    epgMap: {},
    hudTimer: null,
    backendOnline: false,
    edgeFound: false,
  };

  // DOM References
  const el = {
    dashboardTitle: document.getElementById("dashboard-title"),
    dashboardSubtitle: document.getElementById("dashboard-subtitle"),
    backendStatus: document.getElementById("backend-status"),
    backendStatusText: document.getElementById("backend-status-text"),
    btnReloadConfig: document.getElementById("btn-reload-config"),
    btnOpenAddApp: document.getElementById("btn-open-add-app"),
    clockTime: document.getElementById("clock-time"),
    clockDate: document.getElementById("clock-date"),
    appGrid: document.getElementById("app-grid"),
    appsSummary: document.getElementById("apps-summary"),
    homeChannelPill: document.getElementById("home-channel-pill"),
    homeChannelCount: document.getElementById("home-channel-count"),

    // IPTV Modal
    iptvModal: document.getElementById("iptv-modal"),
    iptvLayout: document.getElementById("iptv-layout"),
    playerStage: document.getElementById("player-stage"),
    video: document.getElementById("tv-video"),
    youtubeFrame: document.getElementById("tv-youtube-frame"),
    btnCloseIptv: document.getElementById("btn-close-iptv"),
    playerChannelName: document.getElementById("player-channel-name"),
    playerChannelGroup: document.getElementById("player-channel-group"),
    playerChannelEpg: document.getElementById("player-channel-epg"),
    playerStreamStatus: document.getElementById("player-stream-status"),
    playerQualityBadge: document.getElementById("player-quality-badge"),
    btnHudWebFallback: document.getElementById("btn-hud-web-fallback"),
    btnToggleSidebar: document.getElementById("btn-toggle-sidebar"),

    // Overlay state
    overlayState: document.getElementById("player-overlay-state"),
    spinner: document.getElementById("player-spinner"),
    overlayIcon: document.getElementById("player-overlay-icon"),
    overlayTitle: document.getElementById("player-overlay-title"),
    overlayDesc: document.getElementById("player-overlay-desc"),
    overlayActions: document.getElementById("player-overlay-actions"),
    btnOpenWebFallback: document.getElementById("btn-open-web-fallback"),
    btnRetryStream: document.getElementById("btn-retry-stream"),
    btnTryProxy: document.getElementById("btn-try-proxy"),

    // Player controls
    btnPlayPause: document.getElementById("btn-play-pause"),
    btnPrevChannel: document.getElementById("btn-prev-channel"),
    btnNextChannel: document.getElementById("btn-next-channel"),
    btnMute: document.getElementById("btn-mute"),
    volumeSlider: document.getElementById("volume-slider"),
    qualityControl: document.getElementById("quality-control"),
    btnQualityMenu: document.getElementById("btn-quality-menu"),
    qualityBtnLabel: document.getElementById("quality-btn-label"),
    qualityMenu: document.getElementById("quality-menu"),
    qualityMenuHint: document.getElementById("quality-menu-hint"),
    qualityOptions: document.getElementById("quality-options"),
    btnToggleProxy: document.getElementById("btn-toggle-proxy"),
    btnReloadStream: document.getElementById("btn-reload-stream"),
    btnFullscreen: document.getElementById("btn-fullscreen"),

    // Sidebar
    sidebarMeta: document.getElementById("sidebar-channel-meta"),
    btnToggleSource: document.getElementById("btn-toggle-source"),
    btnReloadChannels: document.getElementById("btn-reload-channels"),
    sourcePanel: document.getElementById("source-panel"),
    inputPlaylistUrl: document.getElementById("input-playlist-url"),
    inputEpgUrl: document.getElementById("input-epg-url"),
    chkCombinePlaylist: document.getElementById("chk-combine-playlist"),
    btnApplySources: document.getElementById("btn-apply-sources"),
    btnResetSources: document.getElementById("btn-reset-sources"),
    sourceEpgStatus: document.getElementById("source-epg-status"),
    searchInput: document.getElementById("channel-search-input"),
    btnClearSearch: document.getElementById("btn-clear-search"),
    categoryTabs: document.getElementById("category-tabs"),
    channelList: document.getElementById("channel-list"),

    // Quick Add App Modal
    addAppModal: document.getElementById("add-app-modal"),
    btnCloseAddApp: document.getElementById("btn-close-add-app"),
    btnCancelAddApp: document.getElementById("btn-cancel-add-app"),
    addAppForm: document.getElementById("add-app-form"),
    presetChips: document.getElementById("preset-chips"),
    inputAppName: document.getElementById("input-app-name"),
    inputAppUrl: document.getElementById("input-app-url"),
    inputAppSubtitle: document.getElementById("input-app-subtitle"),
    inputAppBadge: document.getElementById("input-app-badge"),
    inputAppAccent: document.getElementById("input-app-accent"),
    inputAppIcon: document.getElementById("input-app-icon"),
    accentHexLabel: document.getElementById("accent-hex-label"),

    // Toast
    toastRegion: document.getElementById("toast-region"),
  };

  /* --------------------------------------------------------------------------
     Built-in Crisp Brand Icons (SVG)
     -------------------------------------------------------------------------- */
  const BRAND_ICONS = {
    livetv: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="3" y="6" width="26" height="17" rx="3.5" stroke="currentColor" stroke-width="2.2"/>
        <path d="M11 27H21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M16 23V27" stroke="currentColor" stroke-width="2.2"/>
        <circle cx="10" cy="14.5" r="2.2" fill="#4ade80"/>
        <path d="M15 12h8M15 17h5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>
      </svg>`,
    netflix: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M8.5 5.5H13.3L18.7 20.5V5.5H23.5V26.5H18.9L13.3 11.1V26.5H8.5V5.5Z" fill="#E50914"/>
      </svg>`,
    youtube: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="3" y="7" width="26" height="18" rx="5.5" fill="#FF0033"/>
        <path d="M13.5 12.2L20.8 16L13.5 19.8V12.2Z" fill="#FFFFFF"/>
      </svg>`,
    vidio: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M7.5 8L16 24.5L24.5 8" stroke="#FFFFFF" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="24.5" cy="8.5" r="2.6" fill="#FF2E55"/>
      </svg>`,
    disney: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M6.5 19C9.5 11.5 17 8.5 25.5 11.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M16 14V24M11 19H21" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>
      </svg>`,
    prime: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M13 10.5L21 15L13 19.5V10.5Z" fill="currentColor"/>
        <path d="M7.5 22.5C12.2 25.5 19.8 25.5 24.5 22.5" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round"/>
      </svg>`,
    appletv: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="4" y="7" width="24" height="18" rx="4" stroke="currentColor" stroke-width="2.1"/>
        <path d="M11 16H17M14 13V19M20 13L21.8 19L23.5 13" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`,
    vision: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M6 10L12.5 22L19 10" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M23 12V20M19 16H27" stroke="#2dd4bf" stroke-width="2.4" stroke-linecap="round"/>
      </svg>`,
    web: `
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <circle cx="16" cy="16" r="10.5" stroke="currentColor" stroke-width="2"/>
        <path d="M5.8 16H26.2M16 5.5C18.9 8.5 20.3 12.1 20.3 16C20.3 19.9 18.9 23.5 16 26.5C13.1 23.5 11.7 19.9 11.7 16C11.7 12.1 13.1 8.5 16 5.5Z" stroke="currentColor" stroke-width="1.8"/>
      </svg>`,
  };

  /* --------------------------------------------------------------------------
     Utilities
     -------------------------------------------------------------------------- */
  function showToast(message, type = "info", durationMs = 3600) {
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    el.toastRegion.appendChild(toast);

    window.setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      toast.style.transition = "opacity 180ms ease, transform 180ms ease";
      window.setTimeout(() => toast.remove(), 200);
    }, durationMs);
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getMonogram(name) {
    const words = String(name || "TV")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length >= 2) {
      return (words[0][0] + words[1][0]).toUpperCase();
    }
    return String(name || "TV").slice(0, 2).toUpperCase();
  }

  function isTextInputFocused() {
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName.toLowerCase();
    return tag === "input" || tag === "textarea" || active.isContentEditable;
  }

  function isNativeShell() {
    return Boolean(window.pywebview && window.pywebview.api);
  }

  /* --------------------------------------------------------------------------
     Digital Clock (Indonesian Locale)
     -------------------------------------------------------------------------- */
  function updateClock() {
    const now = new Date();
    const hours = String(now.getHours()).padStart(2, "0");
    const minutes = String(now.getMinutes()).padStart(2, "0");
    el.clockTime.textContent = `${hours}:${minutes}`;

    try {
      const formatted = new Intl.DateTimeFormat("id-ID", {
        weekday: "long",
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(now);
      el.clockDate.textContent = formatted;
    } catch {
      el.clockDate.textContent = now.toDateString();
    }
  }

  /* --------------------------------------------------------------------------
     Backend Health & Data Loading
     -------------------------------------------------------------------------- */
  async function checkBackendHealth() {
    try {
      const resp = await fetch(`${API_BASE}/api/health`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.backendOnline = true;
      state.edgeFound = Boolean(data.edge_found);
      el.backendStatus.dataset.status = "online";
      el.backendStatusText.textContent = data.edge_found
        ? "Bridge Aktif · Edge Siap"
        : "Bridge Aktif";
    } catch {
      state.backendOnline = false;
      state.edgeFound = false;
      el.backendStatus.dataset.status = "offline";
      el.backendStatusText.textContent = "Server Lokal Offline";
    }
  }

  async function loadApps() {
    try {
      const resp = await fetch(`${API_BASE}/api/apps`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.settings = data.settings || {};
      state.apps = Array.isArray(data.apps) ? data.apps : [];

      if (state.settings.title) {
        el.dashboardTitle.textContent = state.settings.title;
        document.title = `${state.settings.title} — Windows 10`;
      }
      if (state.settings.subtitle) {
        el.dashboardSubtitle.textContent = state.settings.subtitle;
      }

      renderAppGrid();
    } catch (err) {
      el.appGrid.innerHTML = `
        <div class="channel-empty" style="grid-column: 1 / -1;">
          Gagal memuat <code>config/apps.json</code> dari backend lokal (${escapeHtml(err.message)}).
          Pastikan <code>launcher.py</code> berjalan di <code>http://localhost:8000</code>.
        </div>`;
    }
  }

  function lookupEpgForChannel(channel) {
    if (!channel || !state.epgMap) return null;
    const rawId = String(channel.id || "").trim().toLowerCase();
    if (!rawId) return null;
    if (state.epgMap[rawId]) return state.epgMap[rawId];
    const baseId = rawId.split("@", 1)[0];
    return state.epgMap[baseId] || null;
  }

  function updatePlayerEpgLine(channel) {
    if (!el.playerChannelEpg) return;
    const epg = lookupEpgForChannel(channel);
    if (!epg || (!epg.title && !epg.next_title)) {
      el.playerChannelEpg.hidden = true;
      el.playerChannelEpg.textContent = "";
      return;
    }

    const parts = [];
    if (epg.title) {
      parts.push(`Sedang tayang: ${epg.title}`);
    }
    if (epg.next_title) {
      parts.push(`Berikutnya: ${epg.next_title}`);
    }
    el.playerChannelEpg.textContent = parts.join(" · ");
    el.playerChannelEpg.title = epg.desc || parts.join(" · ");
    el.playerChannelEpg.hidden = false;
  }

  async function loadEpg({ refresh = false } = {}) {
    const targetUrl = state.epgUrl || state.detectedEpgUrl || "";
    if (!targetUrl && !state.localEpgAvailable) {
      state.epgMap = {};
      if (el.sourceEpgStatus) el.sourceEpgStatus.textContent = "EPG opsional belum diatur";
      updatePlayerEpgLine(getActiveChannel());
      return;
    }

    try {
      if (el.sourceEpgStatus) el.sourceEpgStatus.textContent = "Memuat EPG XMLTV...";
      const params = new URLSearchParams();
      if (targetUrl) params.set("url", targetUrl);
      if (refresh) params.set("refresh", "true");
      const qs = params.toString();
      const resp = await fetch(`${API_BASE}/api/epg${qs ? `?${qs}` : ""}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.epgMap = data.now_playing || {};
      if (el.sourceEpgStatus) {
        el.sourceEpgStatus.textContent = data.available
          ? `EPG aktif · ${data.count} channel`
          : "EPG tidak tersedia";
      }
      updatePlayerEpgLine(getActiveChannel());
    } catch (err) {
      state.epgMap = {};
      if (el.sourceEpgStatus) {
        el.sourceEpgStatus.textContent = `Gagal memuat EPG (${err.message})`;
      }
      updatePlayerEpgLine(getActiveChannel());
    }
  }

  async function loadChannels({ showFeedback = false, forceEpgRefresh = false } = {}) {
    try {
      const params = new URLSearchParams();
      if (state.playlistUrl) {
        params.set("url", state.playlistUrl);
        if (state.combinePlaylists) params.set("combine", "true");
        if (forceEpgRefresh) params.set("refresh", "true");
      }
      const qs = params.toString();
      const endpoint = `${API_BASE}/api/channels${qs ? `?${qs}` : ""}`;
      const resp = await fetch(endpoint, { cache: "no-store" });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        throw new Error(errBody.detail || `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      state.channels = Array.isArray(data.channels) ? data.channels : [];
      state.groups = Array.isArray(data.groups) ? data.groups : [];
      state.detectedEpgUrl = data.epg_url || "";
      state.localEpgAvailable = Boolean(data.local_epg_available);
      state.visibleChannelLimit = CHANNEL_RENDER_CHUNK;

      if (state.selectedGroup !== "Semua" && !state.groups.includes(state.selectedGroup)) {
        state.selectedGroup = "Semua";
      }

      el.homeChannelCount.textContent = `${state.channels.length} channel siap diputar`;
      el.homeChannelPill.hidden = state.channels.length === 0;

      let sourceText = "config/channels.m3u";
      if (state.playlistUrl) {
        try {
          const host = new URL(state.playlistUrl).host;
          sourceText = data.combined ? `Lokal + ${host}` : host;
        } catch {
          sourceText = data.combined ? "Lokal + eksternal" : "URL eksternal";
        }
      } else if (data.sources && data.sources.length) {
        sourceText = data.sources.join(", ");
      }
      el.sidebarMeta.textContent = `${state.channels.length} channel · ${sourceText}`;

      renderCategoryTabs();
      renderChannelList();

      // Load EPG asynchronously without blocking channel list rendering
      loadEpg({ refresh: forceEpgRefresh });

      if (showFeedback) {
        showToast(`Daftar channel dimuat (${state.channels.length} channel).`, "success");
      }
    } catch (err) {
      if (!state.channels.length) {
        el.sidebarMeta.textContent = "Gagal membaca daftar channel";
      }
      if (showFeedback) {
        showToast(`Gagal memuat playlist: ${err.message}`, "error");
      }
    }
  }

  /* --------------------------------------------------------------------------
     Render Home App Grid
     -------------------------------------------------------------------------- */
  function renderCardLogo(iconValue, appName) {
    const iconStr = String(iconValue || "").trim();
    if (iconStr.startsWith("http://") || iconStr.startsWith("https://")) {
      return `<img src="${escapeHtml(iconStr)}" alt="${escapeHtml(appName)}" loading="lazy" />`;
    }
    const key = iconStr.toLowerCase();
    return BRAND_ICONS[key] || BRAND_ICONS.web;
  }

  function renderAppGrid() {
    el.appGrid.innerHTML = "";

    if (!state.apps.length) {
      el.appGrid.innerHTML = `
        <div class="channel-empty" style="grid-column: 1 / -1;">
          Belum ada aplikasi di <code>config/apps.json</code>. Klik <strong>Tambah App</strong> di kanan atas.
        </div>`;
      return;
    }

    el.appsSummary.textContent = `${state.apps.length} layanan siap diakses · klik kartu untuk langsung menonton`;

    for (const app of state.apps) {
      const card = document.createElement("div");
      card.className = "app-card";
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.dataset.appId = app.id;
      card.style.setProperty("--card-accent", app.accent || "#2563eb");

      const isLive = app.type === "iptv";
      const badgeClass = isLive ? "card-badge is-live" : "card-badge";
      const deleteBtnHtml = app.custom
        ? `<button type="button" class="card-delete-btn" data-delete-id="${escapeHtml(app.id)}" title="Hapus shortcut ini dari apps.json" aria-label="Hapus ${escapeHtml(app.name)}">&times;</button>`
        : "";

      card.innerHTML = `
        <div class="card-top">
          <div class="card-logo">${renderCardLogo(app.icon, app.name)}</div>
          <div class="card-top-right">
            ${app.badge ? `<span class="${badgeClass}">${escapeHtml(app.badge)}</span>` : ""}
            ${deleteBtnHtml}
          </div>
        </div>
        <div class="card-body">
          <div>
            <h3 class="card-name">${escapeHtml(app.name)}</h3>
            <p class="card-subtitle">${escapeHtml(app.subtitle || "")}</p>
          </div>
          <div class="card-arrow" aria-hidden="true">
            <svg viewBox="0 0 20 20" fill="none">
              <path d="M7.5 5L12.5 10L7.5 15" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
        </div>
      `;

      card.addEventListener("click", (evt) => {
        const delBtn = evt.target.closest("[data-delete-id]");
        if (delBtn) {
          evt.stopPropagation();
          handleDeleteApp(app);
          return;
        }
        handleAppClick(app, card);
      });

      card.addEventListener("keydown", (evt) => {
        if (evt.key === "Enter" || evt.key === " ") {
          evt.preventDefault();
          handleAppClick(app, card);
        }
      });

      el.appGrid.appendChild(card);
    }
  }

  function getCurrentMonitorBounds() {
    const scr = window.screen || {};
    const x = Number.isFinite(scr.availLeft)
      ? Math.round(scr.availLeft)
      : Math.round(window.screenX || 0);
    const y = Number.isFinite(scr.availTop)
      ? Math.round(scr.availTop)
      : Math.round(window.screenY || 0);
    const width = Math.round(scr.availWidth || window.outerWidth || 1280);
    const height = Math.round(scr.availHeight || window.outerHeight || 720);
    return {
      x,
      y,
      width: Math.max(320, width),
      height: Math.max(240, height),
      fullscreen: Boolean(document.fullscreenElement),
    };
  }

  async function handleAppClick(app, cardEl) {
    if (app.type === "iptv") {
      openIptvModal();
      return;
    }

    cardEl.classList.add("launching");
    try {
      if (isNativeShell() && app.url) {
        const res = await window.pywebview.api.open_url(app.url);
        if (res && res.ok === false) {
          throw new Error(res.error || `Gagal membuka ${app.name}.`);
        }
        return;
      }

      const bounds = getCurrentMonitorBounds();
      const resp = await fetch(`${API_BASE}/launch/${encodeURIComponent(app.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bounds),
      });
      const data = await resp.json().catch(() => ({}));

      if (!resp.ok) {
        throw new Error(data.detail || `Gagal meluncurkan ${app.name} (HTTP ${resp.status})`);
      }

      showToast(
        `Membuka ${app.name} di layar ini — tekan Alt + F4 untuk kembali ke Dashboard.`,
        "success",
        4600
      );
    } catch (err) {
      showToast(err.message, "error", 5200);
    } finally {
      window.setTimeout(() => cardEl.classList.remove("launching"), 320);
    }
  }

  async function handleDeleteApp(app) {
    try {
      const resp = await fetch(`${API_BASE}/api/apps/${encodeURIComponent(app.id)}`, {
        method: "DELETE",
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || "Gagal menghapus aplikasi.");
      showToast(`"${app.name}" dihapus dari config/apps.json.`, "success");
      await loadApps();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  /* --------------------------------------------------------------------------
     IPTV Modal & HLS.js Player (FR-02, FR-03, FR-05)
     -------------------------------------------------------------------------- */
  async function openIptvModal() {
    el.iptvModal.hidden = false;
    document.body.style.overflow = "hidden";
    resetHudIdleTimer();

    await loadChannels();

    // Auto-select first channel if none active yet
    if (!state.activeChannelId && state.channels.length > 0) {
      playChannel(state.channels[0]);
    }
  }

  function stopYouTubeFrame() {
    el.playerStage.classList.remove("youtube-active");
    if (el.youtubeFrame) {
      el.youtubeFrame.hidden = true;
      el.youtubeFrame.removeAttribute("src");
    }
  }

  function closeIptvModal() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    destroyHls();
    stopYouTubeFrame();
    el.video.pause();
    el.video.removeAttribute("src");
    el.video.load();
    state.activeChannelId = null;

    el.iptvModal.hidden = true;
    document.body.style.overflow = "";
    clearTimeout(state.hudTimer);
    el.playerStage.classList.remove("controls-hidden");
    resetQualityState();
    updatePlayPauseIcon();
  }

  function destroyHls() {
    if (state.hls) {
      state.hls.destroy();
      state.hls = null;
    }
  }

  function setStreamState(status, label, overlayConfig = null) {
    el.playerStreamStatus.dataset.state = status;
    el.playerStreamStatus.textContent = label;

    if (state.activeChannelId) {
      state.channelStatuses[state.activeChannelId] = status;
      const itemEl = el.channelList.querySelector(
        `.channel-item[data-channel-id="${CSS.escape(state.activeChannelId)}"]`
      );
      if (itemEl) {
        itemEl.dataset.streamState = status;
      }
    }

    if (!overlayConfig) {
      el.overlayState.hidden = true;
      return;
    }

    el.overlayState.hidden = false;
    el.spinner.hidden = !overlayConfig.loading;
    el.overlayIcon.hidden = Boolean(overlayConfig.loading);
    el.overlayTitle.textContent = overlayConfig.title || "";
    el.overlayDesc.textContent = overlayConfig.desc || "";
    el.overlayActions.hidden = !overlayConfig.showActions;
  }

  function buildStreamUrl(channel, forceProxy = false) {
    const rawUrl = channel.url;
    const opts = channel.options || {};
    const referer = opts["http-referrer"] || "";
    const ua = opts["http-user-agent"] || "";
    const needsProxy = state.useProxy || forceProxy || Boolean(referer || ua);
    if (!needsProxy) return rawUrl;

    let proxyUrl = `${API_BASE}/api/proxy?url=${encodeURIComponent(rawUrl)}`;
    if (referer) proxyUrl += `&referer=${encodeURIComponent(referer)}`;
    if (ua) proxyUrl += `&ua=${encodeURIComponent(ua)}`;
    return proxyUrl;
  }

  function formatBitrate(bps) {
    if (!bps || bps <= 0) return "";
    if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`;
    return `${Math.round(bps / 1000)} kbps`;
  }

  function getResolutionTag(height) {
    if (!height) return "";
    if (height >= 2160) return "4K";
    if (height >= 1080) return "Full HD";
    if (height >= 720) return "HD";
    if (height >= 480) return "SD";
    return "Hemat";
  }

  function resetQualityState() {
    state.qualityLevels = [];
    state.selectedQualityLevel = -1;
    state.currentPlayingHeight = null;
    closeQualityMenu();
    updateQualityIndicators();
    renderQualityMenu();
  }

  function buildQualityOptions(levels) {
    if (!Array.isArray(levels) || levels.length === 0) return [];
    const byKey = new Map();

    levels.forEach((lvl, idx) => {
      const height = Number(lvl.height) || 0;
      const bitrate = Number(lvl.bitrate) || 0;
      const key = height > 0 ? `h:${height}` : `b:${idx}`;
      const existing = byKey.get(key);
      if (!existing || bitrate > existing.bitrate) {
        byKey.set(key, {
          levelIndex: idx,
          height,
          bitrate,
          label: height > 0 ? `${height}p` : formatBitrate(bitrate) || `Kualitas ${idx + 1}`,
          tag: getResolutionTag(height),
        });
      }
    });

    return Array.from(byKey.values()).sort((a, b) => {
      if (b.height !== a.height) return b.height - a.height;
      return b.bitrate - a.bitrate;
    });
  }

  function updateQualityIndicators() {
    const isManual = state.selectedQualityLevel >= 0;
    const selectedOpt = state.qualityLevels.find((q) => q.levelIndex === state.selectedQualityLevel);
    const activeHeightText = state.currentPlayingHeight ? `${state.currentPlayingHeight}p` : "";

    el.btnQualityMenu.classList.toggle("manual-locked", isManual);

    if (isManual && selectedOpt) {
      el.qualityBtnLabel.textContent = selectedOpt.label;
      el.qualityMenuHint.textContent = `Manual · ${selectedOpt.label}`;
      el.playerQualityBadge.textContent = selectedOpt.label;
      el.playerQualityBadge.hidden = false;
    } else {
      el.qualityBtnLabel.textContent = activeHeightText ? `Auto (${activeHeightText})` : "Auto";
      el.qualityMenuHint.textContent = activeHeightText ? `Auto · ${activeHeightText}` : "Otomatis";
      if (activeHeightText) {
        el.playerQualityBadge.textContent = activeHeightText;
        el.playerQualityBadge.hidden = false;
      } else {
        el.playerQualityBadge.hidden = true;
      }
    }
  }

  function renderQualityMenu() {
    el.qualityOptions.innerHTML = "";

    const checkSvg = `
      <svg class="quality-check" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4.5 10.5L8.2 14.2L15.5 6.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;

    const autoBtn = document.createElement("button");
    autoBtn.type = "button";
    autoBtn.className = `quality-option${state.selectedQualityLevel === -1 ? " selected" : ""}`;
    autoBtn.setAttribute("role", "menuitemradio");
    autoBtn.setAttribute("aria-checked", String(state.selectedQualityLevel === -1));
    const autoSub = state.currentPlayingHeight ? `${state.currentPlayingHeight}p` : "Otomatis";
    autoBtn.innerHTML = `
      <span class="quality-opt-main">
        <span>Auto</span>
        <span class="quality-opt-tag">Adaptif</span>
      </span>
      <span class="quality-opt-meta">
        <span>${escapeHtml(autoSub)}</span>
        ${state.selectedQualityLevel === -1 ? checkSvg : ""}
      </span>
    `;
    autoBtn.addEventListener("click", () => selectQuality(-1));
    el.qualityOptions.appendChild(autoBtn);

    if (state.qualityLevels.length === 0) {
      const note = document.createElement("div");
      note.className = "quality-empty";
      note.textContent = "Stream ini hanya menyediakan 1 tingkat kualitas.";
      el.qualityOptions.appendChild(note);
      return;
    }

    for (const opt of state.qualityLevels) {
      const isSelected = state.selectedQualityLevel === opt.levelIndex;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `quality-option${isSelected ? " selected" : ""}`;
      btn.setAttribute("role", "menuitemradio");
      btn.setAttribute("aria-checked", String(isSelected));
      btn.dataset.qualityHeight = String(opt.height || "");
      btn.innerHTML = `
        <span class="quality-opt-main">
          <span>${escapeHtml(opt.label)}</span>
          ${opt.tag ? `<span class="quality-opt-tag">${escapeHtml(opt.tag)}</span>` : ""}
        </span>
        <span class="quality-opt-meta">
          ${opt.bitrate ? `<span>${escapeHtml(formatBitrate(opt.bitrate))}</span>` : ""}
          ${isSelected ? checkSvg : ""}
        </span>
      `;
      btn.addEventListener("click", () => selectQuality(opt.levelIndex));
      el.qualityOptions.appendChild(btn);
    }
  }

  function selectQuality(levelIndex, { persist = true, notify = true } = {}) {
    state.selectedQualityLevel = levelIndex;

    if (state.hls) {
      state.hls.currentLevel = levelIndex;
    }

    const chosen = state.qualityLevels.find((q) => q.levelIndex === levelIndex);
    if (levelIndex >= 0 && chosen && chosen.height) {
      state.currentPlayingHeight = chosen.height;
    }

    if (persist) {
      state.preferredQuality =
        levelIndex === -1 ? "auto" : String(chosen && chosen.height ? chosen.height : "auto");
      savePreferredQuality(state.preferredQuality);
    }

    updateQualityIndicators();
    renderQualityMenu();
    closeQualityMenu();

    if (notify) {
      const label = levelIndex === -1 ? "Auto (Adaptif)" : chosen ? chosen.label : "Manual";
      showToast(`Kualitas video diubah ke ${label}.`, "info", 2200);
    }
  }

  function applyPreferredQuality() {
    if (!state.hls || state.qualityLevels.length === 0) return;
    if (state.preferredQuality === "auto") {
      state.selectedQualityLevel = -1;
      state.hls.currentLevel = -1;
      return;
    }

    const desiredHeight = Number(state.preferredQuality);
    if (!desiredHeight) return;

    // Pick exact match, otherwise closest available resolution
    let best = state.qualityLevels.find((q) => q.height === desiredHeight);
    if (!best) {
      best = state.qualityLevels.reduce((closest, candidate) => {
        if (!closest) return candidate;
        return Math.abs(candidate.height - desiredHeight) < Math.abs(closest.height - desiredHeight)
          ? candidate
          : closest;
      }, null);
    }

    if (best) {
      selectQuality(best.levelIndex, { persist: false, notify: false });
    }
  }

  function openQualityMenu() {
    renderQualityMenu();
    el.qualityMenu.hidden = false;
    el.btnQualityMenu.setAttribute("aria-expanded", "true");
    clearTimeout(state.hudTimer);
    el.playerStage.classList.remove("controls-hidden");
  }

  function closeQualityMenu() {
    if (!el.qualityMenu) return;
    el.qualityMenu.hidden = true;
    el.btnQualityMenu.setAttribute("aria-expanded", "false");
  }

  function toggleQualityMenu() {
    if (el.qualityMenu.hidden) {
      openQualityMenu();
    } else {
      closeQualityMenu();
      resetHudIdleTimer();
    }
  }

  function isYouTubeChannel(channel) {
    if (!channel) return false;
    const opts = channel.options || {};
    if (String(opts.mode || "").toLowerCase() === "youtube") return true;
    const url = String(channel.url || "").toLowerCase();
    return url.includes("youtube.com/embed/") || url.includes("youtube-nocookie.com/embed/");
  }

  function isWebOnlyChannel(channel) {
    if (!channel || isYouTubeChannel(channel)) return false;
    const opts = channel.options || {};
    if (String(opts.mode || "").toLowerCase() === "web") return true;
    const url = String(channel.url || "").toLowerCase();
    return url.startsWith("http") && !url.includes(".m3u8") && !url.includes(".m3u");
  }

  function getChannelWebUrl(channel) {
    if (!channel) return "";
    const optUrl = (channel.options && channel.options["web-url"]) || "";
    if (optUrl) return optUrl;
    return isWebOnlyChannel(channel) ? channel.url : "";
  }

  function updateWebFallbackButtons(channel) {
    const webUrl = getChannelWebUrl(channel);
    const hasWeb = Boolean(webUrl);
    if (el.btnHudWebFallback) el.btnHudWebFallback.hidden = !hasWeb;
    if (el.btnOpenWebFallback) el.btnOpenWebFallback.hidden = !hasWeb;
  }

  async function openActiveChannelWebFallback() {
    const channel = getActiveChannel();
    const webUrl = getChannelWebUrl(channel);
    if (!channel || !webUrl) return;

    try {
      if (isNativeShell()) {
        const res = await window.pywebview.api.open_url(webUrl);
        if (res && res.ok === false) {
          throw new Error(res.error || `Gagal membuka web resmi ${channel.name}.`);
        }
        return;
      }

      const bounds = getCurrentMonitorBounds();
      const resp = await fetch(`${API_BASE}/launch-url`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: webUrl, name: channel.name, ...bounds }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.detail || `Gagal membuka web resmi ${channel.name}.`);
      }
      showToast(
        `Membuka siaran resmi ${channel.name} di layar ini — tekan Alt + F4 untuk kembali.`,
        "success",
        4600
      );
    } catch (err) {
      showToast(err.message, "error", 4800);
    }
  }

  function playChannel(channel, { forceProxy = false } = {}) {
    if (!channel || !channel.url) return;

    const opts = channel.options || {};
    const ytMode = isYouTubeChannel(channel);
    const webOnly = isWebOnlyChannel(channel);
    const effectiveProxy =
      !ytMode &&
      !webOnly &&
      (state.useProxy || forceProxy || Boolean(opts["http-referrer"] || opts["http-user-agent"]));
    state.activeChannelId = channel.id;
    el.playerChannelName.textContent = channel.name;
    el.playerChannelGroup.textContent = ytMode
      ? `${channel.group || "Live TV"} · YouTube Live 24 Jam`
      : webOnly
      ? `${channel.group || "TV Swasta"} · Siaran Web Resmi (${isNativeShell() ? "Dalam Jendela" : "Edge App Mode"})`
      : `${channel.group || "Live TV"} · Channel #${String(channel.number).padStart(2, "0")}${effectiveProxy ? " · Proxy CORS" : ""}`;
    resetQualityState();
    updateWebFallbackButtons(channel);
    updatePlayerEpgLine(channel);

    renderChannelList();

    // Direct inline YouTube Live 24/7 embed playback
    if (ytMode && el.youtubeFrame) {
      destroyHls();
      el.video.pause();
      el.video.removeAttribute("src");
      el.video.load();
      el.btnRetryStream.hidden = true;
      el.btnTryProxy.hidden = true;
      el.playerStage.classList.add("youtube-active");
      el.youtubeFrame.hidden = false;
      el.youtubeFrame.src = channel.url;
      setStreamState("live", "LIVE YT", null);
      return;
    }

    stopYouTubeFrame();

    // Direct web-mode channels (RCTI+, Vidio, etc.) open in the same native window or Edge App Mode
    if (webOnly) {
      destroyHls();
      el.video.pause();
      el.video.removeAttribute("src");
      el.video.load();
      const returnHint = isNativeShell()
        ? "klik tombol ⌂ Beranda atau tekan Alt + H untuk kembali"
        : "tekan Alt + F4 untuk kembali";
      setStreamState("live", "WEB RESMI", {
        loading: false,
        title: `${channel.name} — Siaran Web Resmi`,
        desc: `Saluran ini tidak menyediakan URL .m3u8 publik. Membuka langsung di jendela ini (${returnHint}).`,
        showActions: true,
      });
      el.btnRetryStream.hidden = true;
      el.btnTryProxy.hidden = true;
      openActiveChannelWebFallback();
      return;
    }

    el.btnRetryStream.hidden = false;
    el.btnTryProxy.hidden = false;

    setStreamState("loading", "Memuat...", {
      loading: true,
      title: `Menghubungkan ke ${channel.name}`,
      desc: effectiveProxy
        ? "Memuat stream melalui Proxy CORS lokal..."
        : "Menyiapkan siaran HLS (.m3u8)...",
      showActions: false,
    });

    destroyHls();
    const targetUrl = buildStreamUrl(channel, effectiveProxy);

    if (window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
        maxBufferLength: 24,
        manifestLoadingTimeOut: 12000,
        levelLoadingTimeOut: 12000,
      });
      state.hls = hls;

      let mediaRecoveryAttempts = 0;

      hls.on(window.Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        state.qualityLevels = buildQualityOptions(data.levels || hls.levels || []);
        applyPreferredQuality();
        if (!state.currentPlayingHeight && state.qualityLevels.length > 0) {
          state.currentPlayingHeight = state.qualityLevels[0].height || null;
        }
        updateQualityIndicators();
        renderQualityMenu();

        el.video.play().catch(() => {
          // Autoplay may require click if unmuted
          setStreamState("live", "Siap Putar", null);
          updatePlayPauseIcon();
        });
      });

      hls.on(window.Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
        const level = hls.levels[data.level];
        if (level && level.height) {
          state.currentPlayingHeight = level.height;
          updateQualityIndicators();
          if (!el.qualityMenu.hidden) {
            renderQualityMenu();
          }
        }
      });

      hls.on(window.Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;

        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
          mediaRecoveryAttempts += 1;
          hls.recoverMediaError();
          return;
        }

        // Auto-retry once through local backend CORS proxy when direct load hits network/CORS block
        if (
          data.type === window.Hls.ErrorTypes.NETWORK_ERROR &&
          !effectiveProxy &&
          state.backendOnline
        ) {
          playChannel(channel, { forceProxy: true });
          return;
        }

        destroyHls();
        const reason = data.details ? `(${data.details})` : "";
        const hint = effectiveProxy
          ? "Server stream mungkin sedang offline atau geo-restricted."
          : "Stream gagal dimuat (bisa karena CORS atau server sedang offline). Coba tombol Proxy CORS di bawah.";

        setStreamState("error", "Offline / Error", {
          loading: false,
          title: `Tidak dapat memutar ${channel.name}`,
          desc: `${hint} ${reason}`.trim(),
          showActions: true,
        });
      });

      hls.loadSource(targetUrl);
      hls.attachMedia(el.video);
    } else if (el.video.canPlayType("application/vnd.apple.mpegurl")) {
      el.video.src = targetUrl;
      el.video.play().catch(() => {});
    } else {
      setStreamState("error", "Browser Tidak Mendukung", {
        loading: false,
        title: "hls.js tidak termuat",
        desc: "Pastikan koneksi internet aktif saat pertama kali membuka agar hls.js dapat dimuat.",
        showActions: true,
      });
    }
  }

  function getActiveChannel() {
    return state.channels.find((ch) => ch.id === state.activeChannelId) || null;
  }

  function getFilteredChannels() {
    const query = state.searchQuery.trim().toLowerCase();
    return state.channels.filter((ch) => {
      const matchesGroup =
        state.selectedGroup === "Semua" || (ch.group || "Umum") === state.selectedGroup;
      if (!matchesGroup) return false;
      if (!query) return true;
      return (
        ch.name.toLowerCase().includes(query) ||
        (ch.group || "").toLowerCase().includes(query) ||
        String(ch.number).includes(query)
      );
    });
  }

  function switchChannelByDelta(delta) {
    const list = getFilteredChannels();
    if (!list.length) return;
    const currentIdx = list.findIndex((ch) => ch.id === state.activeChannelId);
    const nextIdx =
      currentIdx === -1
        ? 0
        : (currentIdx + delta + list.length) % list.length;
    playChannel(list[nextIdx]);
  }

  function renderCategoryTabs() {
    const categories = ["Semua", ...state.groups];
    el.categoryTabs.innerHTML = "";

    for (const cat of categories) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `category-tab${state.selectedGroup === cat ? " active" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(state.selectedGroup === cat));
      btn.textContent = cat;
      btn.addEventListener("click", () => {
        state.selectedGroup = cat;
        state.visibleChannelLimit = CHANNEL_RENDER_CHUNK;
        renderCategoryTabs();
        renderChannelList();
      });
      el.categoryTabs.appendChild(btn);
    }
  }

  function renderChannelList() {
    const filtered = getFilteredChannels();
    el.channelList.innerHTML = "";

    if (!filtered.length) {
      el.channelList.innerHTML = `
        <div class="channel-empty">
          Tidak ada channel yang cocok.<br/>
          Edit <code>config/channels.m3u</code> untuk menambah saluran.
        </div>`;
      return;
    }

    const limit = state.visibleChannelLimit || CHANNEL_RENDER_CHUNK;
    const slice = filtered.slice(0, limit);
    const fragment = document.createDocumentFragment();

    for (const ch of slice) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = ch.id === state.activeChannelId;
      btn.className = `channel-item${isActive ? " active" : ""}`;
      btn.dataset.channelId = ch.id;
      btn.dataset.streamState = state.channelStatuses[ch.id] || "idle";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(isActive));

      const avatarContent = ch.logo
        ? `<img src="${escapeHtml(ch.logo)}" alt="" loading="lazy" onerror="this.remove();" />`
        : escapeHtml(getMonogram(ch.name));

      const webBadge = isYouTubeChannel(ch)
        ? " · YouTube 24J"
        : isWebOnlyChannel(ch)
        ? " · Web Resmi"
        : "";
      btn.innerHTML = `
        <span class="channel-num">${String(ch.number).padStart(2, "0")}</span>
        <span class="channel-avatar">${avatarContent}</span>
        <span class="channel-info">
          <span class="channel-title">${escapeHtml(ch.name)}</span>
          <span class="channel-group">${escapeHtml((ch.group || "Umum") + webBadge)}</span>
        </span>
        <span class="channel-status-dot" aria-hidden="true"></span>
      `;

      // Fallback monogram if logo image fails
      const img = btn.querySelector("img");
      if (img) {
        img.addEventListener("error", () => {
          const avatar = btn.querySelector(".channel-avatar");
          if (avatar) avatar.textContent = getMonogram(ch.name);
        });
      }

      btn.addEventListener("click", () => playChannel(ch));
      fragment.appendChild(btn);
    }

    if (filtered.length > slice.length) {
      const remaining = filtered.length - slice.length;
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "channel-load-more";
      moreBtn.textContent = `Tampilkan lebih banyak (${remaining} tersisa)`;
      moreBtn.addEventListener("click", () => {
        state.visibleChannelLimit = limit + CHANNEL_RENDER_CHUNK;
        renderChannelList();
      });
      fragment.appendChild(moreBtn);
    }

    el.channelList.appendChild(fragment);
  }

  /* --------------------------------------------------------------------------
     Player Controls & HUD Auto-Hide
     -------------------------------------------------------------------------- */
  function togglePlayPause() {
    if (!state.activeChannelId) return;
    if (el.video.paused) {
      el.video.play().catch(() => {});
    } else {
      el.video.pause();
    }
    updatePlayPauseIcon();
  }

  function updatePlayPauseIcon() {
    const playIcon = el.btnPlayPause.querySelector(".icon-play");
    const pauseIcon = el.btnPlayPause.querySelector(".icon-pause");
    const isPlaying = !el.video.paused && !el.video.ended;
    playIcon.toggleAttribute("hidden", isPlaying);
    pauseIcon.toggleAttribute("hidden", !isPlaying);
    el.btnPlayPause.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
  }

  function updateVolumeUi() {
    const volOn = el.btnMute.querySelector(".icon-vol-on");
    const volOff = el.btnMute.querySelector(".icon-vol-off");
    const muted = el.video.muted || el.video.volume === 0;
    volOn.toggleAttribute("hidden", muted);
    volOff.toggleAttribute("hidden", !muted);
    el.volumeSlider.value = muted ? "0" : String(el.video.volume);
  }

  function toggleMute() {
    el.video.muted = !el.video.muted;
    if (!el.video.muted && el.video.volume === 0) {
      el.video.volume = 0.7;
    }
    updateVolumeUi();
  }

  function togglePlayerFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (el.playerStage.requestFullscreen) {
      el.playerStage.requestFullscreen().catch(() => {});
    }
  }

  function updateProxyToggleUi() {
    el.btnToggleProxy.classList.toggle("active", state.useProxy);
  }

  function resetHudIdleTimer() {
    el.playerStage.classList.remove("controls-hidden");
    clearTimeout(state.hudTimer);
    if (!el.iptvModal.hidden && !el.video.paused && el.qualityMenu.hidden) {
      state.hudTimer = window.setTimeout(() => {
        if (
          !el.iptvModal.hidden &&
          !el.video.paused &&
          el.overlayState.hidden &&
          el.qualityMenu.hidden
        ) {
          el.playerStage.classList.add("controls-hidden");
        }
      }, 3200);
    }
  }

  /* --------------------------------------------------------------------------
     Quick Add App Modal (FR-07)
     -------------------------------------------------------------------------- */
  function openAddAppModal() {
    el.addAppForm.reset();
    el.inputAppBadge.value = "DRM Native";
    el.inputAppAccent.value = "#1d4ed8";
    el.accentHexLabel.textContent = "#1d4ed8";
    el.inputAppIcon.value = "web";
    el.addAppModal.hidden = false;
    window.setTimeout(() => el.inputAppName.focus(), 40);
  }

  function closeAddAppModal() {
    el.addAppModal.hidden = true;
  }

  async function handleAddAppSubmit(evt) {
    evt.preventDefault();
    const payload = {
      name: el.inputAppName.value.trim(),
      url: el.inputAppUrl.value.trim(),
      subtitle: el.inputAppSubtitle.value.trim() || "Streaming via Edge App Mode",
      badge: el.inputAppBadge.value.trim() || "App Mode",
      accent: el.inputAppAccent.value || "#2563eb",
      icon: el.inputAppIcon.value || "web",
    };

    try {
      const resp = await fetch(`${API_BASE}/api/apps`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || "Gagal menambahkan aplikasi.");

      closeAddAppModal();
      showToast(`"${payload.name}" ditambahkan ke config/apps.json.`, "success");
      await loadApps();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  /* --------------------------------------------------------------------------
     Event Listeners
     -------------------------------------------------------------------------- */
  function bindEvents() {
    // Topbar actions
    el.btnReloadConfig.addEventListener("click", async () => {
      await Promise.all([checkBackendHealth(), loadApps(), loadChannels()]);
      showToast("Konfigurasi apps.json & channels.m3u dimuat ulang.", "success");
    });

    const btnToggleHomeFs = document.getElementById("btn-toggle-home-fs");
    if (btnToggleHomeFs) {
      btnToggleHomeFs.addEventListener("click", () => {
        if (isNativeShell() && window.pywebview.api.toggle_fullscreen) {
          window.pywebview.api.toggle_fullscreen();
          return;
        }
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else if (document.documentElement.requestFullscreen) {
          document.documentElement.requestFullscreen().catch(() => {});
        }
      });
    }

    const btnExitTv = document.getElementById("btn-exit-tv");
    if (btnExitTv) {
      btnExitTv.addEventListener("click", async () => {
        showToast("Menutup Smart TV Dashboard...", "info", 2000);
        if (isNativeShell() && window.pywebview.api.exit_app) {
          try {
            await window.pywebview.api.exit_app();
          } catch {
            // Window may already be destroyed
          }
          return;
        }
        try {
          await fetch(`${API_BASE}/api/shutdown`, { method: "POST" });
        } catch {
          // Ignore network error as server exits
        }
        window.setTimeout(() => {
          window.close();
        }, 250);
      });
    }

    el.btnOpenAddApp.addEventListener("click", openAddAppModal);
    el.btnCloseAddApp.addEventListener("click", closeAddAppModal);
    el.btnCancelAddApp.addEventListener("click", closeAddAppModal);
    el.addAppModal.addEventListener("click", (evt) => {
      if (evt.target === el.addAppModal) closeAddAppModal();
    });
    el.addAppForm.addEventListener("submit", handleAddAppSubmit);

    el.inputAppAccent.addEventListener("input", () => {
      el.accentHexLabel.textContent = el.inputAppAccent.value;
    });

    el.presetChips.addEventListener("click", (evt) => {
      const chip = evt.target.closest(".preset-chip");
      if (!chip) return;
      el.inputAppName.value = chip.dataset.name || "";
      el.inputAppUrl.value = chip.dataset.url || "";
      el.inputAppSubtitle.value = chip.dataset.subtitle || "";
      el.inputAppIcon.value = chip.dataset.icon || "web";
      el.inputAppAccent.value = chip.dataset.accent || "#2563eb";
      el.accentHexLabel.textContent = el.inputAppAccent.value;
      el.inputAppBadge.value = chip.dataset.badge || "DRM Native";
    });

    // IPTV modal controls
    el.btnCloseIptv.addEventListener("click", closeIptvModal);
    el.btnToggleSidebar.addEventListener("click", () => {
      el.iptvLayout.classList.toggle("sidebar-collapsed");
    });
    el.btnReloadChannels.addEventListener("click", () =>
      loadChannels({ showFeedback: true, forceEpgRefresh: true })
    );

    // Playlist & EPG Source Switcher
    if (el.btnToggleSource && el.sourcePanel) {
      el.btnToggleSource.addEventListener("click", () => {
        const willOpen = el.sourcePanel.hidden;
        el.sourcePanel.hidden = !willOpen;
        el.btnToggleSource.classList.toggle("active", willOpen);
        el.btnToggleSource.setAttribute("aria-expanded", String(willOpen));
        if (willOpen) {
          el.inputPlaylistUrl.value = state.playlistUrl || "";
          el.inputEpgUrl.value = state.epgUrl || "";
          if (el.chkCombinePlaylist) el.chkCombinePlaylist.checked = state.combinePlaylists;
          el.inputPlaylistUrl.focus();
        }
      });
    }

    if (el.btnApplySources) {
      el.btnApplySources.addEventListener("click", async () => {
        const nextPlaylist = el.inputPlaylistUrl.value.trim();
        const nextEpg = el.inputEpgUrl.value.trim();
        const nextCombine = el.chkCombinePlaylist ? el.chkCombinePlaylist.checked : true;

        if (nextPlaylist && !/^https?:\/\//i.test(nextPlaylist)) {
          showToast("URL playlist harus diawali http:// atau https://", "error");
          return;
        }
        if (nextEpg && !/^https?:\/\//i.test(nextEpg)) {
          showToast("URL EPG harus diawali http:// atau https://", "error");
          return;
        }

        state.playlistUrl = nextPlaylist;
        state.epgUrl = nextEpg;
        state.combinePlaylists = nextCombine;
        saveStorage(PLAYLIST_URL_KEY, nextPlaylist);
        saveStorage(EPG_URL_KEY, nextEpg);
        saveStorage(COMBINE_PLAYLIST_KEY, nextCombine ? "true" : "false");

        await loadChannels({ showFeedback: true, forceEpgRefresh: true });
      });
    }

    if (el.btnResetSources) {
      el.btnResetSources.addEventListener("click", async () => {
        state.playlistUrl = "";
        state.epgUrl = "";
        state.combinePlaylists = true;
        saveStorage(PLAYLIST_URL_KEY, "");
        saveStorage(EPG_URL_KEY, "");
        saveStorage(COMBINE_PLAYLIST_KEY, "true");
        if (el.inputPlaylistUrl) el.inputPlaylistUrl.value = "";
        if (el.inputEpgUrl) el.inputEpgUrl.value = "";
        if (el.chkCombinePlaylist) el.chkCombinePlaylist.checked = true;
        await loadChannels({ showFeedback: true, forceEpgRefresh: true });
      });
    }

    // Search
    el.searchInput.addEventListener("input", () => {
      state.searchQuery = el.searchInput.value;
      state.visibleChannelLimit = CHANNEL_RENDER_CHUNK;
      el.btnClearSearch.hidden = !state.searchQuery;
      renderChannelList();
    });
    el.btnClearSearch.addEventListener("click", () => {
      el.searchInput.value = "";
      state.searchQuery = "";
      el.btnClearSearch.hidden = true;
      renderChannelList();
      el.searchInput.focus();
    });

    // Video & player controls
    el.btnPlayPause.addEventListener("click", togglePlayPause);
    el.btnPrevChannel.addEventListener("click", () => switchChannelByDelta(-1));
    el.btnNextChannel.addEventListener("click", () => switchChannelByDelta(1));
    el.btnMute.addEventListener("click", toggleMute);
    el.volumeSlider.addEventListener("input", () => {
      const val = Number(el.volumeSlider.value);
      el.video.volume = val;
      el.video.muted = val === 0;
      updateVolumeUi();
    });

    el.btnFullscreen.addEventListener("click", togglePlayerFullscreen);
    el.video.addEventListener("dblclick", togglePlayerFullscreen);
    el.video.addEventListener("click", () => {
      resetHudIdleTimer();
    });

    el.btnQualityMenu.addEventListener("click", (evt) => {
      evt.stopPropagation();
      toggleQualityMenu();
    });
    document.addEventListener("click", (evt) => {
      if (!el.qualityMenu.hidden && !el.qualityControl.contains(evt.target)) {
        closeQualityMenu();
        resetHudIdleTimer();
      }
    });

    if (el.btnHudWebFallback) {
      el.btnHudWebFallback.addEventListener("click", openActiveChannelWebFallback);
    }
    if (el.btnOpenWebFallback) {
      el.btnOpenWebFallback.addEventListener("click", openActiveChannelWebFallback);
    }

    el.btnReloadStream.addEventListener("click", () => {
      const active = getActiveChannel();
      if (active) playChannel(active);
    });
    el.btnRetryStream.addEventListener("click", () => {
      const active = getActiveChannel();
      if (active) playChannel(active);
    });
    el.btnTryProxy.addEventListener("click", () => {
      state.useProxy = true;
      updateProxyToggleUi();
      const active = getActiveChannel();
      if (active) playChannel(active);
    });
    el.btnToggleProxy.addEventListener("click", () => {
      state.useProxy = !state.useProxy;
      updateProxyToggleUi();
      showToast(
        state.useProxy
          ? "Proxy CORS lokal diaktifkan untuk pemutar TV."
          : "Proxy CORS dinonaktifkan (mode koneksi langsung).",
        "info"
      );
      const active = getActiveChannel();
      if (active) playChannel(active);
    });

    // Video lifecycle events
    el.video.addEventListener("play", updatePlayPauseIcon);
    el.video.addEventListener("playing", () => {
      setStreamState("live", "LIVE", null);
      updatePlayPauseIcon();
      resetHudIdleTimer();
    });
    el.video.addEventListener("waiting", () => {
      if (state.activeChannelId) {
        el.playerStreamStatus.dataset.state = "loading";
        el.playerStreamStatus.textContent = "Buffering...";
      }
    });
    el.video.addEventListener("pause", () => {
      updatePlayPauseIcon();
      el.playerStage.classList.remove("controls-hidden");
    });
    el.video.addEventListener("ended", () => {
      updatePlayPauseIcon();
      el.playerStage.classList.remove("controls-hidden");
    });
    el.video.addEventListener("error", () => {
      const active = getActiveChannel();
      if (!active || state.hls) return;
      setStreamState("error", "Offline / Error", {
        loading: false,
        title: `Gagal memutar ${active.name}`,
        desc: "Stream tidak dapat dibuka oleh pemutar video.",
        showActions: true,
      });
    });

    el.playerStage.addEventListener("mousemove", resetHudIdleTimer);
    el.playerStage.addEventListener("mousedown", resetHudIdleTimer);

    // Keyboard shortcuts (FR-05)
    document.addEventListener("keydown", (evt) => {
      if (!el.addAppModal.hidden) {
        if (evt.key === "Escape") {
          evt.preventDefault();
          closeAddAppModal();
        }
        return;
      }

      if (!el.iptvModal.hidden) {
        if (evt.key === "Escape") {
          evt.preventDefault();
          if (!el.qualityMenu.hidden) {
            closeQualityMenu();
            resetHudIdleTimer();
          } else if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          } else {
            closeIptvModal();
          }
          return;
        }

        if (
          isTextInputFocused() ||
          (evt.target && evt.target.closest && evt.target.closest("input, textarea, select, [contenteditable]"))
        ) {
          return;
        }

        if (evt.code === "Space") {
          evt.preventDefault();
          togglePlayPause();
          resetHudIdleTimer();
        } else if (evt.key === "f" || evt.key === "F") {
          evt.preventDefault();
          togglePlayerFullscreen();
        } else if (evt.key === "q" || evt.key === "Q") {
          evt.preventDefault();
          toggleQualityMenu();
        } else if (evt.key === "m" || evt.key === "M") {
          evt.preventDefault();
          toggleMute();
          resetHudIdleTimer();
        } else if (evt.key === "[") {
          evt.preventDefault();
          switchChannelByDelta(-1);
        } else if (evt.key === "]") {
          evt.preventDefault();
          switchChannelByDelta(1);
        } else if (evt.key === "ArrowUp") {
          evt.preventDefault();
          el.video.muted = false;
          el.video.volume = Math.min(1, Number((el.video.volume + 0.1).toFixed(2)));
          updateVolumeUi();
          resetHudIdleTimer();
        } else if (evt.key === "ArrowDown") {
          evt.preventDefault();
          el.video.volume = Math.max(0, Number((el.video.volume - 0.1).toFixed(2)));
          updateVolumeUi();
          resetHudIdleTimer();
        }
      }
    });
  }

  /* --------------------------------------------------------------------------
     Bootstrap
     -------------------------------------------------------------------------- */
  async function init() {
    updateClock();
    window.setInterval(updateClock, 15000);
    updateVolumeUi();
    updateProxyToggleUi();
    bindEvents();

    await Promise.all([checkBackendHealth(), loadApps(), loadChannels()]);
  }

  init();
})();
