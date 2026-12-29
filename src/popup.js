/* global chrome */
(() => {
  'use strict';

  const els = {
    toggle: document.getElementById('toggle'),
    statusCard: document.getElementById('statusCard'),
    statusTitle: document.getElementById('statusTitle'),
    statusBadge: document.getElementById('statusBadge'),
    statusDetail: document.getElementById('statusDetail'),
    stats: document.getElementById('stats'),
    statOptimized: document.getElementById('statOptimized'),
    statRemoved: document.getElementById('statRemoved'),
    statFallback: document.getElementById('statFallback'),
    fallbackNote: document.getElementById('fallbackNote'),
  };

  const DEFAULT_TOTALS = {
    optimizedStreams: 0,
    pcdnRemoved: 0,
    fallbackStreams: 0,
    updatedAt: 0,
  };

  let activeTab = null;
  let refreshing = false;

  function setToggle(enabled) {
    els.toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
    els.toggle.title = enabled ? '点击关闭插件' : '点击启用插件';
  }

  function setStatus(tone, title, detail, badge) {
    els.statusCard.dataset.tone = tone;
    els.statusTitle.textContent = title;
    els.statusDetail.textContent = detail;
    els.statusBadge.textContent = badge;
  }

  function isBilibiliUrl(urlString) {
    try {
      const host = new URL(urlString).hostname.toLowerCase();
      return host === 'bilibili.com' || host.endsWith('.bilibili.com');
    } catch (_error) {
      return false;
    }
  }

  function normalizeTotals(raw) {
    const totals = Object.assign({}, DEFAULT_TOTALS);
    if (raw && typeof raw === 'object') {
      for (const key of ['optimizedStreams', 'pcdnRemoved', 'fallbackStreams']) {
        const count = Number(raw[key]);
        totals[key] = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      }
      const updatedAt = Number(raw.updatedAt);
      totals.updatedAt = Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0;
    }
    return totals;
  }

  function renderTotals(totals) {
    els.statOptimized.textContent = String(totals.optimizedStreams || 0);
    els.statRemoved.textContent = String(totals.pcdnRemoved || 0);
    els.statFallback.textContent = String(totals.fallbackStreams || 0);
  }

  async function readState() {
    try {
      const stored = await chrome.storage.local.get({
        enabled: true,
        totals: DEFAULT_TOTALS,
      });
      return {
        enabled: stored.enabled !== false,
        totals: normalizeTotals(stored.totals),
      };
    } catch (_error) {
      return { enabled: true, totals: normalizeTotals(null) };
    }
  }

  function render(status, enabled, totals) {
    // These three rows are lifetime totals across every Bilibili page, even
    // when the current tab is not a Bilibili page or the guard is disabled.
    renderTotals(totals);
    els.fallbackNote.hidden = true;

    if (!enabled) {
      setStatus('off', '插件已关闭', '当前页面的播放地址会原样交给 B 站播放器。打开右上角开关即可重新启用。', '已关闭');
      return;
    }

    if (!status) {
      if (activeTab && isBilibiliUrl(activeTab.url || '')) {
        setStatus('idle', '需要刷新当前页', '这个 B 站标签页是在安装或更新插件之前打开的。按 F5 刷新后，插件才会接管播放请求。', '待刷新');
      } else {
        setStatus('idle', '请打开 B 站视频页', '插件只在 bilibili.com 的页面里运行。进入一个视频后，点击工具栏图标查看本页状态。', '未连接');
      }
      return;
    }

    if (!status.enabled) {
      setStatus('off', '插件已关闭', '当前页面的播放地址会原样交给 B 站播放器。打开右上角开关即可重新启用。', '已关闭');
      return;
    }

    if (!status.isVideoPage) {
      setStatus('idle', '已连接 B 站，等待视频页', '进入视频、番剧、课堂或合集播放页后，这里会显示本页的保护情况。', '待机');
      return;
    }

    if (!status.pageReady) {
      setStatus('idle', '正在等待页面脚本', '如果状态一直停在这里，刷新这个 B 站视频页后再打开插件。', '检测中');
      return;
    }

    const stats = status.stats;
    if (!stats || !stats.responses) {
      setStatus('idle', '已就绪，等待播放数据', '如果视频已经加载却没有统计，刷新本页让插件重新接管播放接口。', '已就绪');
      return;
    }

    if (stats.fallbackStreams > 0) {
      els.fallbackNote.hidden = false;
      els.fallbackNote.textContent = stats.optimizedStreams > 0
        ? `本页还有 ${stats.fallbackStreams} 条流没有普通 CDN 候选，已保留 PCDN 兜底，避免再次无源可播。`
        : `本页 ${stats.fallbackStreams} 条流都只有 PCDN 候选。为了不把播放拦坏，已原样保留；本页没有可切换的普通 CDN。`;
    }

    if (stats.optimizedStreams > 0 && stats.fallbackStreams > 0) {
      setStatus('good', '已避开能避开的 PCDN', `本页处理 ${stats.responses} 次播放响应、${stats.streams} 条音视频流。有替代的流已切换，没有替代的流已安全放行。`, '部分避开');
    } else if (stats.optimizedStreams > 0) {
      setStatus('good', '已切换到普通 CDN', `本页处理 ${stats.responses} 次播放响应、${stats.streams} 条音视频流，PCDN 地址已从这些流中剔除。`, '已避开');
    } else if (stats.fallbackStreams > 0) {
      setStatus('warn', '没有可替换的普通 CDN', `本页 ${stats.streams} 条音视频流都只有 PCDN 候选，已原样保留，视频仍可正常播放。`, '已安全兜底');
    } else {
      setStatus('good', '当前没有 PCDN 地址', `本页 ${stats.streams} 条音视频流已经是普通 CDN，无需改写。`, '普通 CDN');
    }
  }

  async function refresh() {
    if (refreshing) {
      return;
    }
    refreshing = true;
    try {
      const state = await readState();
      setToggle(state.enabled);

      let tabs = [];
      try {
        tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      } catch (_error) {
        tabs = [];
      }
      activeTab = tabs && tabs[0] ? tabs[0] : null;

      let status = null;
      if (activeTab && typeof activeTab.id === 'number') {
        try {
          status = await chrome.tabs.sendMessage(activeTab.id, { type: 'BILI_GUARD_GET_STATUS' });
        } catch (_error) {
          status = null;
        }
      }
      render(status, state.enabled, state.totals);
    } finally {
      refreshing = false;
    }
  }

  els.toggle.addEventListener('click', async () => {
    const next = els.toggle.getAttribute('aria-checked') !== 'true';
    els.toggle.disabled = true;
    try {
      await chrome.storage.local.set({ enabled: next });
      setToggle(next);
      await new Promise((resolve) => window.setTimeout(resolve, 150));
      await refresh();
    } finally {
      els.toggle.disabled = false;
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes.enabled || changes.totals)) {
      refresh();
    }
  });

  refresh();
  window.setInterval(refresh, 1000);
})();
