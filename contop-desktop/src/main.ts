import { setupFeishuTasks } from "./feishu-tasks";
import { refreshDeviceHosts } from "./device-hosts";
import { invoke } from "@tauri-apps/api/core";
import { setupLocalChat } from "./local-chat";
import { setupDemonstrations } from "./demonstrations";
import { setupWorkSkills } from "./work-skills";
import { setupConnections } from "./connections";
import { setupCloudTasks } from "./cloud-tasks";
import { setupCloudLayout } from "./cloud-layout";
import { setupCloudFullscreen } from "./cloud-fullscreen";
import { setupInbox } from "./inbox";
import { setupScheduledTasks } from "./scheduled-tasks";
import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";

type ServerStatus = "stopped" | "starting" | "running" | "stopping" | "error";

async function refreshMacReadiness(): Promise<void> {
  const status = document.getElementById("mac-readiness-status");
  const data = document.getElementById("mac-readiness-data");
  try {
    const result = await invoke<{
      platform: string; data_dir: string;
      desktop_screen_recording: boolean; desktop_accessibility: boolean;
    }>("desktop_readiness");
    if (result.platform !== "macos") {
      document.getElementById("mac-readiness-card")!.style.display = "none";
      return;
    }
    if (data) data.textContent = `隔离数据目录：${result.data_dir}`;
    const label = (allowed: boolean) => allowed ? "桌面进程已授权" : "桌面进程未授权";
    if (status) status.textContent = `屏幕录制：${label(result.desktop_screen_recording)}；辅助功能：${label(result.desktop_accessibility)}。Python 后端权限与同会话接管：待人工验证。`;
  } catch {
    if (status) status.textContent = "无法读取原生权限状态；浏览器预览不能证明 Mac 已就绪。请使用 Tauri 桌面开发入口。";
  }
}

interface ProviderAuthEntry {
  mode: "api_key" | "cli_proxy";
  proxy_url: string;
}

interface Settings {
  version: number;
  gemini_api_key: string;
  openai_api_key: string;
  anthropic_api_key: string;
  openrouter_api_key: string;
  deepseek_api_key: string;
  desktop_provider?: "deepseek" | "openai" | "codex" | "workbuddy";
  openai_base_url?: string;
  openai_model?: string;
  codex_model?: string;
  openai_wire_api?: string;
  restricted_paths: string[];
  forbidden_commands: string[];
  keep_host_awake: boolean;
  proxy_auto_start: boolean;
  destructive_patterns: string[];
  provider_auth?: {
    gemini: ProviderAuthEntry;
    anthropic: ProviderAuthEntry;
    openai: ProviderAuthEntry;
  };
}

interface ConnectionInfo {
  lan_ip: string;
  tailscale_ip: string | null;
  tailscale_available: boolean;
  tunnel_url: string | null;
  tunnel_active: boolean;
  tunnel_kind?: "private" | "cloudflare";
  connected_clients: number;
  has_active_token: boolean;
  token_expires_at: string | null;
  token_connection_type: string | null;
  active_token: string | null;
  server_port: number;
}

let pollingTimer: ReturnType<typeof setInterval> | null = null;
let connectionInfoTimer: ReturnType<typeof setInterval> | null = null;
let proxyWatchdogTimer: ReturnType<typeof setInterval> | null = null;
/** Providers the user explicitly stopped - watchdog won't auto-restart these. */
const userStoppedProxies = new Set<"anthropic" | "gemini" | "openai">();
let connectionInfoFetching = false;
let currentBlobUrl: string | null = null;
let currentSettings: Settings | null = null;
let currentServerStatus: ServerStatus = "stopped";
let activeApiKey = "";
let startupTimerInterval: ReturnType<typeof setInterval> | null = null;
let startupStartTime = 0;
let previousHasActiveToken: boolean | null = null;
/** Set when forget-connection runs while server is down - cleared after server-side revoke succeeds */
let pendingForgetRevoke = false;
let showingTempQR = false;
let deviceEverConnected = false;
let lastKnownClients = 0;
let minClientsSinceTempQR = 0;
let tempDeviceConnected = false;
let devicesPollingTimer: ReturnType<typeof setInterval> | null = null;
let lastEventTimestamp: string | null = null;
let notificationsReady = false;

interface DeviceInfo {
  device_id: string | null;
  device_name: string | null;
  connection_type: string;
  connected: boolean;
  connection_path: string | null;
  last_location: string | null;
  last_seen: string | null;
  paired_at: string;
  expires_at: string;
}

interface DeviceEvent {
  type: string;
  device_id: string | null;
  device_name: string | null;
  details?: string;
  timestamp: string;
}

interface DeviceListResponse {
  devices: DeviceInfo[];
  events: DeviceEvent[];
}

// --- DOM Accessors ---

const $ = (id: string) => document.getElementById(id)!;
const statusDot = () => $("status-dot");
const statusText = () => $("status-text");
const sidebarDot = () => $("sidebar-status-dot");
const sidebarText = () => $("sidebar-status-text");
const startupTimer = () => $("startup-timer");
const startupDetail = () => $("startup-detail");
const qrImage = () => $("qr-image") as HTMLImageElement;
const qrPlaceholder = () => $("qr-placeholder");
const startBtn = () => $("start-btn") as HTMLButtonElement;
const stopBtn = () => $("stop-btn") as HTMLButtonElement;
const restartBtn = () => $("restart-btn") as HTMLButtonElement;

/** Native-looking confirm dialog that avoids the browser's "localhost says" prefix. */
function appConfirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML = `
      <div class="confirm-card">
        <p class="confirm-message">${escapeHtml(message)}</p>
        <div class="confirm-actions">
          <button class="confirm-btn confirm-cancel">取消</button>
          <button class="confirm-btn confirm-ok">确定</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector(".confirm-cancel")!.addEventListener("click", () => { overlay.remove(); resolve(false); });
    overlay.querySelector(".confirm-ok")!.addEventListener("click", () => { overlay.remove(); resolve(true); });
  });
}

const STATUS_COLORS: Record<ServerStatus, string> = {
  running: "#22c55e",
  starting: "#f59e0b",
  stopping: "#f59e0b",
  stopped: "#6b7280",
  error: "#ef4444",
};

const STATUS_LABELS: Record<ServerStatus, string> = {
  stopped: "已停止",
  starting: "正在启动",
  stopping: "正在停止…",
  running: "运行中",
  error: "错误",
};

// --- Page Navigation ---

const VALID_PAGES = new Set(["cloud", "chat", "inbox", "schedules", "workflows", "connections", "home", "setup", "skills", "devices", "settings"]);

function navigateTo(pageId: string) {
  if (pageId === "home") pageId = "devices";
  if (!VALID_PAGES.has(pageId)) return;
  try { sessionStorage.setItem('jerry-current-page', pageId); } catch { /* Storage may be unavailable. */ }

  document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
  document.querySelectorAll(".nav-item").forEach((n) => n.classList.remove("active"));

  const page = $(`page-${pageId}`);
  if (page) page.classList.add("active");

  const navBtn = document.querySelector(`.nav-item[data-page="${pageId === "setup" ? "settings" : pageId}"]`);
  if (navBtn) navBtn.classList.add("active");
}

// --- Status Management ---

function updateStatus(status: ServerStatus, message?: string) {
  currentServerStatus = status;
  const color = STATUS_COLORS[status];
  const label = STATUS_LABELS[status];

  statusDot().style.backgroundColor = color;
  statusText().textContent = label;
  sidebarDot().style.backgroundColor = color;

  // Sidebar status text
  if (status === "running") {
    sidebarText().textContent = "服务运行中";
  } else if (status === "starting") {
    sidebarText().textContent = "服务正在启动…";
  } else if (status === "error") {
    sidebarText().textContent = "服务异常";
  } else {
    sidebarText().textContent = "服务已停止";
  }

  // Pulsing animation for starting state
  if (status === "starting") {
    statusDot().classList.add("pulsing");
    sidebarDot().classList.add("pulsing");
  } else {
    statusDot().classList.remove("pulsing");
    sidebarDot().classList.remove("pulsing");
  }

  // Startup timer visibility
  if (status !== "starting") {
    stopStartupTimer();
  }

  // Startup detail - show contextual messages or error info
  const detail = startupDetail();
  if (status === "starting") {
    detail.style.display = "";
    detail.style.color = "";
    detail.textContent = "正在通过 uv 启动 Python 服务，首次运行可能需要一些时间。";
  } else if (status === "error" && message) {
    detail.style.display = "";
    detail.style.color = "var(--red)";
    detail.textContent = message;
  } else {
    detail.style.display = "none";
    detail.style.color = "";
    detail.textContent = "";
  }

  // Re-enable start button on error so user can retry
  if (status === "error") {
    startBtn().disabled = false;
    stopBtn().disabled = true;
  }

  // Restart button: only enabled when server is running
  restartBtn().disabled = status !== "running";

  updateSetupStep1();
}

// --- Startup Timer (progressive, no hard timeout) ---

function startStartupTimer() {
  startupStartTime = Date.now();
  let lastMilestone = 0;
  startupTimer().style.display = "";
  startupTimer().textContent = "0s";

  startupTimerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - startupStartTime) / 1000);
    startupTimer().textContent = `${elapsed}s`;

    // Update detail message at milestones (>= with guard to fire once per tier)
    if (elapsed >= 120 && lastMilestone < 120) {
      lastMilestone = 120;
      startupDetail().textContent = "启动时间较长，请检查是否已安装 uv 和 Python 3.12。";
    } else if (elapsed >= 60 && lastMilestone < 60) {
      lastMilestone = 60;
      startupDetail().textContent = "尚未收到健康检查响应，请检查独立后端日志和依赖准备情况。";
    } else if (elapsed >= 30 && lastMilestone < 30) {
      lastMilestone = 30;
      startupDetail().textContent = "正在等待后端健康检查响应，初始化状态尚不明确。";
    } else if (elapsed >= 15 && lastMilestone < 15) {
      lastMilestone = 15;
      startupDetail().textContent = "正在等待后端健康检查响应…";
    }
  }, 1000);
}

function stopStartupTimer() {
  if (startupTimerInterval !== null) {
    clearInterval(startupTimerInterval);
    startupTimerInterval = null;
  }
  const el = document.getElementById("startup-timer");
  if (el) el.style.display = "none";
}

// --- Health Polling (no hard timeout) ---

function stopPolling() {
  if (pollingTimer !== null) {
    clearInterval(pollingTimer);
    pollingTimer = null;
  }
}

function startHealthPolling() {
  const SAFETY_TIMEOUT_MS = 180_000; // 3 minutes - generous fallback
  const pollStart = Date.now();
  let consecutiveErrors = 0;
  let healthCheckRunning = false;

  pollingTimer = setInterval(async () => {
    if (healthCheckRunning) return; // Prevent overlapping async callbacks
    healthCheckRunning = true;
    try {
      const healthy = await invoke<boolean>("check_server_health");
      if (healthy) {
        consecutiveErrors = 0;
        stopPolling();
        updateStatus("running");
        startBtn().disabled = true;
        stopBtn().disabled = false;
        activeApiKey = currentSettings?.gemini_api_key || "";
        showConnectionInfo();
        // If a forget/revoke happened while server was down, tokens.json was
        // already deleted by forget_connection - the server started with 0 tokens.
        // No need for a server-side DELETE (which could race with the new token).
        // Just clear the flag and create a fresh QR.
        const wasForgetPending = pendingForgetRevoke;
        pendingForgetRevoke = false;
        try { await fetchQRCode(true); } catch { /* QR fetch failed - error shown in placeholder */ }
        // Poll faster (1s) after a pending forget - the mobile's "Forget Connection"
        // also sends DELETE /api/pair which may revoke the token we just created.
        // Fast polling detects this and regenerates the QR before the user scans.
        startConnectionInfoPolling(wasForgetPending ? 1000 : 5000);
        startDevicesPolling();
        initNotifications();
        return;
      }
      consecutiveErrors = 0;
    } catch (error) {
      consecutiveErrors++;
      stopPolling();
      updateStatus("error", String(error));
      return;
    }

    healthCheckRunning = false;

    // Safety fallback: if the process died or something is very wrong
    const elapsed = Date.now() - pollStart;
    if (elapsed > SAFETY_TIMEOUT_MS) {
      stopPolling();
      updateStatus("error", "服务超过 3 分钟未响应，请尝试停止后重新启动。");
    } else if (consecutiveErrors >= 20 && elapsed > 30_000) {
      // 20 consecutive errors (10s of failures) after at least 30s - process likely crashed
      stopPolling();
      updateStatus("error", "服务进程可能已意外停止，请尝试重新启动。");
    }
  }, 500);
}

// --- Connection Info ---

function stopConnectionInfoPolling() {
  if (connectionInfoTimer !== null) {
    clearInterval(connectionInfoTimer);
    connectionInfoTimer = null;
  }
}

async function fetchConnectionInfo() {
  if (connectionInfoFetching) return;
  connectionInfoFetching = true;
  try {
    const info = await invoke<ConnectionInfo>("fetch_connection_info");

    const lanEl = $("info-lan-ip");
    if (lanEl) lanEl.textContent = info.lan_ip;

    const tsEl = $("info-tailscale");
    const tsBadge = $("info-tailscale-badge");
    if (tsEl && tsBadge) {
      if (info.tailscale_available && info.tailscale_ip) {
        tsEl.textContent = info.tailscale_ip;
        tsBadge.textContent = "已启用";
        tsBadge.className = "info-badge";
        tsBadge.style.display = "";
      } else {
        tsEl.textContent = "未安装";
        tsBadge.style.display = "none";
      }
    }

    const tunnelEl = $("info-tunnel");
    const tunnelBadge = $("info-tunnel-badge");
    if (tunnelEl && tunnelBadge) {
      if (info.tunnel_active && info.tunnel_url) {
        const host = info.tunnel_url.replace("https://", "").split("/")[0];
        tunnelEl.textContent = host;
        tunnelBadge.textContent = "已启用";
        tunnelBadge.className = "info-badge";
        tunnelBadge.style.display = "";
      } else {
        tunnelEl.textContent = "未启用";
        tunnelBadge.style.display = "none";
      }
    }

    const clientsEl = $("info-clients");
    if (clientsEl) clientsEl.textContent = String(info.connected_clients);

    const hintEl = $("connection-hint");
    if (hintEl) {
      if (info.tailscale_available) {
        hintEl.textContent = "已检测到 Tailscale，请在使用前检查手机连通性和 Mac 权限。";
        hintEl.className = "hint-green";
      } else if (info.tunnel_active) {
        hintEl.textContent = info.tunnel_kind === "private"
          ? "jerry助手 私有中继已启动 — 手机重新扫码后可使用移动数据；仍需验证画面和接管权限。"
          : "通过 Cloudflare 隧道远程访问（重连受限），也可配置 Tailscale。";
        hintEl.className = "hint-amber";
      } else {
        hintEl.textContent = "仅限局域网，设备需要连接同一 Wi-Fi。";
        hintEl.className = "hint-gray";
      }
    }

    // Token expiry note
    const expiryEl = $("token-expiry");
    if (expiryEl) {
      if (info.has_active_token && info.token_expires_at) {
        const expiresAt = new Date(info.token_expires_at);
        const now = new Date();
        const daysRemaining = Math.ceil((expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

        if (daysRemaining <= 0) {
          expiryEl.textContent = "配对令牌已过期，已生成新二维码";
          expiryEl.className = "info-badge expired";
        } else if (daysRemaining <= 3) {
          expiryEl.textContent = `配对令牌将在 ${daysRemaining} 天后过期`;
          expiryEl.className = "info-badge expiring";
        } else {
          expiryEl.textContent = `到期日期：${expiresAt.toLocaleDateString("zh-CN")}`;
          expiryEl.className = "info-badge";
        }
        expiryEl.style.display = "";
      } else {
        expiryEl.style.display = "none";
      }
    }

    // Manual connection details - show toggle when there's an active token
    const manualToggle = $("manual-details-toggle");
    const manualTokenEl = $("manual-token");
    const manualHostEl = $("manual-host");
    const manualPortEl = $("manual-port");
    if (info.has_active_token && info.active_token) {
      manualToggle.style.display = "";
      manualTokenEl.textContent = info.active_token;
      manualHostEl.textContent = info.lan_ip;
      manualPortEl.textContent = String(info.server_port);
    } else {
      manualToggle.style.display = "none";
      $("manual-details").style.display = "none";
    }

    // Track if a device has ever connected during this permanent pairing session.
    // This persists across temporary disconnects (phone sleep, network switch)
    // but resets when the token is revoked (forget).
    const pairedStatusEl = $("paired-status");
    const forgetBtnEl = $("forget-connection-btn");
    const tempQRBtnEl = $("temp-qr-btn");
    const isPermanentlyPaired = info.has_active_token && info.token_connection_type === "permanent";

    if (isPermanentlyPaired && info.connected_clients > 0) {
      deviceEverConnected = true;
    }

    // Track client count for temp QR baseline comparison
    lastKnownClients = info.connected_clients;

    // Temp QR logic: detect when a temp device actually connects by tracking
    // the minimum client count seen since the QR was shown. When the same phone
    // switches from permanent→temp, the count dips (phone disconnects) then
    // rises (phone reconnects via temp QR). Detecting the rise above the minimum
    // handles both same-device switching and new-device connections.
    if (showingTempQR) {
      if (!tempDeviceConnected) {
        // Track the lowest client count seen - catches phone disconnecting from permanent
        minClientsSinceTempQR = Math.min(minClientsSinceTempQR, info.connected_clients);

        if (info.connected_clients > minClientsSinceTempQR) {
          // Client count rose above the minimum → a temp device connected
          tempDeviceConnected = true;
          qrImage().style.display = "none";
          qrPlaceholder().style.display = "none";
          const notice = $("qr-notice");
          notice.textContent = "临时设备已连接。";
          notice.style.display = "block";
          if (tempQRBtnEl) {
            tempQRBtnEl.textContent = "显示二维码";
            (tempQRBtnEl as HTMLButtonElement).disabled = false;
            tempQRBtnEl.style.display = "";
          }
          const cancelBtnEl = $("cancel-temp-qr-btn");
          if (cancelBtnEl) cancelBtnEl.style.display = "none";
          if (forgetBtnEl) forgetBtnEl.style.display = "";
          if (pairedStatusEl) pairedStatusEl.style.display = "none";
          // Revert to normal polling speed
          startConnectionInfoPolling();
        }
      } else if (info.connected_clients === 0) {
        // All devices disconnected - reset temp QR state so permanent UI takes over
        showingTempQR = false;
        tempDeviceConnected = false;
        if (tempQRBtnEl) {
          tempQRBtnEl.textContent = "生成临时二维码";
          (tempQRBtnEl as HTMLButtonElement).disabled = false;
        }
        const cancelBtnEl2 = $("cancel-temp-qr-btn");
        if (cancelBtnEl2) cancelBtnEl2.style.display = "none";
        startConnectionInfoPolling();
      }
      // else: QR still showing (no temp device yet) or temp device still connected - no action
    }

    if (!showingTempQR && pairedStatusEl) {
      const cancelBtnEl3 = $("cancel-temp-qr-btn");
      if (cancelBtnEl3) cancelBtnEl3.style.display = "none";
      if (isPermanentlyPaired && deviceEverConnected) {
        // Device has connected at least once: hide QR, show paired status
        pairedStatusEl.style.display = "";
        qrImage().style.display = "none";
        qrPlaceholder().style.display = "none";
        $("qr-notice").style.display = "none";
        if (forgetBtnEl) forgetBtnEl.style.display = "";
        if (tempQRBtnEl) tempQRBtnEl.style.display = "";
      } else {
        // No device connected yet: keep QR visible, hide paired controls
        pairedStatusEl.style.display = "none";
        if (forgetBtnEl) forgetBtnEl.style.display = "none";
        // Always show temp QR button - users can generate temp access even before permanent pairing
        if (tempQRBtnEl) tempQRBtnEl.style.display = "";
      }
    }

    // Cross-device sync: detect token revocation and auto-regenerate QR
    if (previousHasActiveToken === true && !info.has_active_token) {
      // Token was just revoked (e.g., mobile forgot connection) - regenerate QR
      showingTempQR = false;
      deviceEverConnected = false;
      tempDeviceConnected = false;
      minClientsSinceTempQR = 0;
      try {
        await fetchQRCode(true);
        const notice = $("qr-notice");
        notice.textContent = "已忘记连接，请扫描新二维码配对。";
        notice.style.display = "block";
      } catch { /* server may be restarting - fetchQRCode already shows the error */ }
    }
    previousHasActiveToken = info.has_active_token;
  } catch {
    // Server may not be ready yet
  } finally {
    connectionInfoFetching = false;
  }
}

// --- Devices Tab ---

function formatDate(iso: string | null): string {
  if (!iso) return "-";
  try {
    const d = new Date(iso);
    return d.toLocaleDateString("zh-CN", { month: "short", day: "numeric", year: "numeric" });
  } catch { return "-"; }
}

function formatTime(iso: string | null): string {
  if (!iso) return "-";
  try {
    const d = new Date(iso);
    return d.toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  } catch { return "-"; }
}

function connectionPathLabel(path: string | null): string {
  if (!path) return "-";
  const map: Record<string, string> = { lan: "局域网", tailscale: "Tailscale", tunnel: "隧道" };
  return map[path] || path;
}

/** Shared cleanup after forgetting the connection - resets pairing state, QR area, and device list. */
async function performForgetCleanup() {
  try { await invoke("forget_connection"); } catch { /* best-effort */ }

  // Reset state tracking
  previousHasActiveToken = false;
  showingTempQR = false;
  deviceEverConnected = false;
  tempDeviceConnected = false;
  minClientsSinceTempQR = 0;

  // Reset QR area
  const pairedEl = $("paired-status");
  if (pairedEl) pairedEl.style.display = "none";
  $("forget-connection-btn").style.display = "none";
  $("temp-qr-btn").style.display = "none";
  $("cancel-temp-qr-btn").style.display = "none";
  const expiryEl = $("token-expiry");
  if (expiryEl) expiryEl.style.display = "none";

  // Clear device list
  renderDeviceList([]);

  // Generate fresh QR - if server is down, mark as pending so we revoke + regenerate on next start
  try {
    await fetchQRCode(true);
    await pollDevices();
    const notice = $("qr-notice");
    notice.textContent = "已忘记连接，请扫描新二维码配对。";
    notice.style.display = "block";
  } catch {
    pendingForgetRevoke = true;
    const notice = $("qr-notice");
    notice.textContent = "已在本机忘记连接，启动服务后会显示新二维码。";
    notice.style.display = "block";
    qrImage().style.display = "none";
    qrPlaceholder().textContent = "服务离线，启动后将重新生成二维码。";
    qrPlaceholder().style.display = "block";
  }
}

function renderDeviceList(devices: DeviceInfo[]) {
  const listEl = $("devices-list");
  const emptyEl = $("devices-empty");

  if (devices.length === 0) {
    listEl.innerHTML = "";
    emptyEl.style.display = "";
    return;
  }

  emptyEl.style.display = "none";
  listEl.innerHTML = devices.map(d => {
    const statusClass = d.connected ? "connected" : "disconnected";
    const statusLabel = d.connected ? "已连接" : "已断开";
    const safeName = escapeHtml(d.device_name || "未知设备");
    const safeLocation = escapeHtml(d.last_location || "-");
    const safeDeviceId = escapeHtml(d.device_id || "");
    return `
      <div class="device-card">
        <div class="device-card-header">
          <div class="device-name">
            <span class="device-status-dot ${statusClass}"></span>
            ${safeName}
          </div>
          <span class="device-status-badge ${statusClass}">${statusLabel}</span>
        </div>
        <div class="device-meta">
          <div class="device-meta-item">
            <span class="label">连接</span>
            <span class="value"><span class="connection-path-badge">${connectionPathLabel(d.connection_path)}</span></span>
          </div>
          <div class="device-meta-item">
            <span class="label">最近连接位置（非实时定位）</span>
            <span class="value">${safeLocation}</span>
          </div>
          <div class="device-meta-item">
            <span class="label">配对时间</span>
            <span class="value">${formatDate(d.paired_at)}</span>
          </div>
          <div class="device-meta-item">
            <span class="label">最近在线</span>
            <span class="value">${formatTime(d.last_seen)}</span>
          </div>
        </div>
        <div class="device-meta">
          <div class="device-meta-item"><span class="label">授权类型</span><span class="value">${d.connection_type === 'permanent' ? '长期配对' : '临时连接'}</span></div>
          <div class="device-meta-item"><span class="label">授权有效期</span><span class="value">${d.expires_at ? formatDate(d.expires_at) : '未返回'}</span></div>
        </div>
        <div class="device-actions">
          <button class="btn-revoke" data-device-id="${safeDeviceId}">撤销授权</button>
        </div>
      </div>`;
  }).join("");

  // Attach revoke handlers
  listEl.querySelectorAll(".btn-revoke").forEach(btn => {
    btn.addEventListener("click", async () => {
      const deviceId = (btn as HTMLElement).dataset.deviceId;
      try {
        const path = deviceId
          ? `/api/pair?device_id=${encodeURIComponent(deviceId)}`
          : "/api/pair";
        await invoke("proxy_delete", { path });
        await pollDevices();
      } catch (e) {
        // Only offer forget fallback for connection errors (server offline), not server-side HTTP errors
        if (!String(e).includes("Connection Failed")) return;
        if (await appConfirm("服务已离线，要忘记整个连接吗？\n下次启动服务时，所有设备的授权都将被撤销。")) {
          await performForgetCleanup();
        }
      }
    });
  });
}

function processDeviceEvents(events: DeviceEvent[]) {
  if (!events.length) return;

  // Update last event timestamp
  const latest = events[events.length - 1];
  lastEventTimestamp = latest.timestamp;

  if (!notificationsReady) return;

  for (const event of events) {
    const name = event.device_name || "未知设备";
    if (event.type === "connected") {
      sendNotification({ title: "设备已连接", body: `${name} 已连接` });
    } else if (event.type === "token_replaced") {
      sendNotification({ title: "设备授权已替换", body: `新配对已替换设备 ${name} 的访问权限` });
    } else if (event.type === "revoked") {
      sendNotification({ title: "设备授权已撤销", body: `${name} 的访问权限已撤销` });
    }
  }
}

async function pollDevices() {
  if (document.getElementById("page-devices")?.classList.contains("active")) void refreshDeviceHosts();
  try {
    const sinceParam = lastEventTimestamp ? `?since=${encodeURIComponent(lastEventTimestamp)}` : "";
    const data = await invoke<DeviceListResponse>("proxy_get", { path: `/api/devices${sinceParam}` });
    renderDeviceList(data.devices);
    processDeviceEvents(data.events);
  } catch (e) {
    console.debug("Device poll failed:", e);
  }
}

function startDevicesPolling() {
  stopDevicesPolling();
  pollDevices();
  devicesPollingTimer = setInterval(pollDevices, 5000);
}

function stopDevicesPolling() {
  if (devicesPollingTimer !== null) {
    clearInterval(devicesPollingTimer);
    devicesPollingTimer = null;
  }
}

async function initNotifications() {
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      const perm = await requestPermission();
      granted = perm === "granted";
    }
    notificationsReady = granted;
  } catch {
    notificationsReady = false;
  }
}

function startConnectionInfoPolling(intervalMs = 5000) {
  stopConnectionInfoPolling();
  fetchConnectionInfo();
  connectionInfoTimer = setInterval(fetchConnectionInfo, intervalMs);
}

function showConnectionInfo() {
  $("connection-info").style.display = "";
}

function hideConnectionInfo() {
  $("connection-info").style.display = "none";
}

// --- Setup step status ---

function updateSetupStep1() {
  const statusEl = $("setup-server-status");
  if (!statusEl) return;
  if (currentServerStatus === "running") {
    statusEl.textContent = "运行中";
    statusEl.className = "setup-card-status running";
  } else {
    statusEl.textContent = "";
    statusEl.className = "setup-card-status";
  }
}

// --- QR Code ---

async function fetchQRCode(_force = false, connectionType?: string) {
  try {
    // Omit connection_type param entirely when not specified - Tauri Option<String>
    // requires the key to be absent (not null) to deserialize as None
    const args: Record<string, string> = {};
    if (connectionType) {
      args.connection_type = connectionType;
    }
    const bytes = await invoke<number[]>("fetch_qr_code", args);
    const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
    if (currentBlobUrl) {
      URL.revokeObjectURL(currentBlobUrl);
    }
    currentBlobUrl = URL.createObjectURL(blob);
    qrImage().src = currentBlobUrl;
    qrImage().style.display = "block";
    qrPlaceholder().style.display = "none";
  } catch (e) {
    qrPlaceholder().textContent = `二维码加载失败：${e}`;
    qrPlaceholder().style.display = "block";
    throw e;
  }
}

// --- Server Lifecycle ---

// ─── Proxy lifecycle ──────────────────────────────────────────────────────────

/** Extract port number from a proxy URL like "http://localhost:3457". */
function portFromUrl(url: string, fallback: number): number {
  try { return parseInt(new URL(url).port, 10) || fallback; } catch { return fallback; }
}

// A cloud subscription bridge may keep the proxy alive outside this window.
const externalProxies = new Set<string>();
async function readProxyStatus(provider: string): Promise<{status: string}> {
  const result = await invoke<{status: string}>("proxy_status", {provider});
  externalProxies.delete(provider);
  if (result.status !== "stopped") return result;
  try {
    const health = await invoke<{status: string}>("proxy_post", {path: "/api/provider-health", body: {provider}});
    if (health.status === "ok") { externalProxies.add(provider); return {status: "running"}; }
  } catch { /* No externally managed listener. */ }
  return result;
}

/** Update the dot indicator and Start/Stop button states for one provider. */
function updateProxyStatusUI(provider: string, status: "running" | "stopped" | "degraded" | "starting"): void {
  const dot = document.getElementById(`proxy-dot-${provider}`);
  if (dot) {
    dot.className = `proxy-dot ${status}`;
    const titles: Record<string, string> = {
      running: "运行中", stopped: "已停止",
      degraded: "进程仍在运行，但 CLI 会话失败", starting: "正在启动…",
    };
    dot.title = titles[status] || status;
  }
  const startBtn = document.getElementById(`sub-start-${provider}`) as HTMLButtonElement | null;
  const stopBtn = document.getElementById(`sub-stop-${provider}`) as HTMLButtonElement | null;
  const processAlive = status !== "stopped";
  if (startBtn) startBtn.disabled = processAlive;
  if (stopBtn) {
    stopBtn.disabled = !processAlive || externalProxies.has(provider);
    stopBtn.title = externalProxies.has(provider) ? "由后台服务管理，供本地和云端共同使用" : "停止代理";
  }
  if (externalProxies.has(provider)) {
    const statusText = document.getElementById(`sub-status-${provider}`);
    if (statusText) statusText.textContent = "后台订阅服务运行中 · 本地与云端共用";
  }
}

/** Notify the server of proxy changes so it pushes live status to mobile. */
async function notifyProxyChange(): Promise<void> {
  try {
    await invoke("proxy_post", { path: "/api/notify-proxy-change", body: {} });
  } catch { /* server may be stopping */ }
}

/** Poll proxy_status for every provider in parallel and refresh the UI dots. */
async function refreshAllProxyStatuses(): Promise<void> {
  await Promise.all(
    (["anthropic", "gemini", "openai"] as const).map(async (provider) => {
      try {
        const result = await readProxyStatus(provider);
        const s = result.status as "running" | "stopped" | "degraded" | "starting";
        updateProxyStatusUI(provider, s);
      } catch {
        updateProxyStatusUI(provider, "stopped");
      }
    }),
  );
}

/** Start proxies for cli_proxy providers, stop proxies for api_key providers. */
async function syncProxies(settings: Settings): Promise<void> {
  const providerAuth = settings.provider_auth;
  if (!providerAuth) return;
  for (const provider of ["anthropic", "gemini", "openai"] as const) {
    const cfg = providerAuth[provider];
    if (cfg?.mode === "cli_proxy") {
      // Mode changed to cli_proxy - clear any prior user-stop intent and start
      userStoppedProxies.delete(provider);
      const port = cfg.proxy_url ? portFromUrl(cfg.proxy_url, 0) || undefined : undefined;
      try { await invoke("start_proxy", { provider, port }); } catch { /* already running or npx not found */ }
    } else {
      try { await invoke("stop_proxy", { provider }); } catch { /* not running */ }
    }
  }
  void refreshAllProxyStatuses();
  // Re-check health after proxies have had time to bind their ports (fast + slow)
  setTimeout(() => { void refreshAllProxyStatuses(); void notifyProxyChange(); }, 2000);
  setTimeout(() => void refreshAllProxyStatuses(), 5000);
}

/** Poll proxy status every 30 s and restart any that should be running but have exited. */
let watchdogRunning = false;
function startProxyWatchdog(): void {
  if (proxyWatchdogTimer) return;
  proxyWatchdogTimer = setInterval(async () => {
    if (watchdogRunning || !currentSettings?.provider_auth) return;
    watchdogRunning = true;
    try {
      for (const provider of ["anthropic", "gemini", "openai"] as const) {
        try {
          const result = await readProxyStatus(provider);
          const s = result.status as "running" | "stopped" | "degraded" | "starting";
          updateProxyStatusUI(provider, s);
          const shouldManage = !userStoppedProxies.has(provider) && currentSettings.proxy_auto_start !== false && currentSettings.provider_auth[provider]?.mode === "cli_proxy";
          if (!shouldManage) continue;
          if (s === "degraded") {
            // Kill broken proxy so next cycle restarts it cleanly
            try { await invoke("stop_proxy", { provider }); } catch { /* already dead */ }
            updateProxyStatusUI(provider, "stopped");
          } else if (s === "stopped") {
            const cfg = currentSettings.provider_auth[provider];
            const port = cfg?.proxy_url ? portFromUrl(cfg.proxy_url, 0) || undefined : undefined;
            await invoke("start_proxy", { provider, port });
            updateProxyStatusUI(provider, "starting");
            setTimeout(() => void refreshAllProxyStatuses(), 2000);
          }
        } catch { /* ignore - server may be stopping */ }
      }
    } finally {
      watchdogRunning = false;
    }
  }, 30_000);
}

function stopProxyWatchdog(): void {
  if (proxyWatchdogTimer) {
    clearInterval(proxyWatchdogTimer);
    proxyWatchdogTimer = null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────

async function startServer() {
  if (["starting", "running", "stopping"].includes(currentServerStatus)) return;
  updateStatus("starting");
  startBtn().disabled = true;
  stopBtn().disabled = true;
  // Reset QR area
  qrImage().style.display = "none";
  qrPlaceholder().textContent = "正在等待服务…";
  qrPlaceholder().style.display = "block";
  $("qr-notice").style.display = "none";

  try {
    await invoke("start_server");
  } catch (e) {
    // Python may be restarting while Vite reloads the UI.
    if (!String(e).includes("Server is already running")) {
      updateStatus("error", String(e));
      return;
    }
  }

  updateStatus("starting");
  startBtn().disabled = true;
  stopBtn().disabled = false; // Allow user to abort startup
  startStartupTimer();
  startHealthPolling();
  // Start proxies based on auto-start setting
  if (currentSettings) {
    if (currentSettings.proxy_auto_start !== false) {
      void syncProxies(currentSettings);
    }
    startProxyWatchdog();
  }
}

async function stopServer() {
  updateStatus("stopping");
  startBtn().disabled = true;
  stopBtn().disabled = true;
  stopPolling();
  stopStartupTimer();
  stopConnectionInfoPolling();
  stopDevicesPolling();
  stopProxyWatchdog();
  userStoppedProxies.clear();
  // Kill all CLI proxy processes - they serve no purpose without the server
  for (const provider of ["anthropic", "gemini", "openai"] as const) {
    try { await invoke("stop_proxy", { provider }); } catch { /* already stopped */ }
    updateProxyStatusUI(provider, "stopped");
  }
  await notifyProxyChange();
  hideConnectionInfo();
  // Mark all displayed devices as disconnected (server is off, we can't know real status)
  document.querySelectorAll("#devices-list .device-status-dot").forEach(dot => {
    dot.className = "device-status-dot disconnected";
  });
  document.querySelectorAll("#devices-list .device-status-badge").forEach(badge => {
    badge.className = "device-status-badge disconnected";
    badge.textContent = "已断开";
  });
  try {
    await invoke("stop_server");
  } catch {
    // Already stopped
  }
  if (currentBlobUrl) {
    URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = null;
  }
  qrImage().src = "";
  qrImage().style.display = "none";
  qrPlaceholder().textContent = "启动服务后生成配对二维码";
  qrPlaceholder().style.display = "block";
  $("qr-notice").style.display = "none";
  updateStatus("stopped");
  stopBtn().disabled = true;
  startBtn().disabled = false;
}

async function restartServer() {
  restartBtn().disabled = true;
  await stopServer();
  try {
    await startServer();
  } catch {
    // startServer handles its own error state via updateStatus("error"),
    // but ensure buttons are recoverable
    startBtn().disabled = false;
  }
}

// --- API Key ---

function updateApiKeyPrompt() {
  // Model configuration affects this hint only, never startup or pairing.
  const hasKey = [
    currentSettings?.gemini_api_key,
    currentSettings?.openai_api_key,
    currentSettings?.anthropic_api_key,
    currentSettings?.openrouter_api_key,
    currentSettings?.deepseek_api_key,
  ].some((key) => typeof key === "string" && key.trim().length > 0);
  const hasAnySubscription = currentSettings?.provider_auth &&
    (["gemini", "anthropic", "openai"] as const).some(
      (p) => currentSettings!.provider_auth?.[p]?.mode === "cli_proxy"
    );
  const hasApiKey = hasKey || !!hasAnySubscription;
  const prompt = $("api-key-prompt");
  prompt.style.display = hasApiKey ? "none" : "";
  $("api-key-prompt-text").textContent = "无需密钥即可启动、配对、看屏和人工操控；配置模型后才能执行 AI 任务。";
}

async function savePromptApiKey() {
  const input = $("prompt-key-input") as HTMLInputElement;
  const key = input.value.trim();
  if (!key) return;

  try {
    const settings = await invoke<Settings>("load_settings");
    settings.gemini_api_key = key;
    await invoke("save_settings", { settings });
    currentSettings = settings;
    await onApiKeyChanged(key);
    input.value = "";
  } catch (e) {
    const text = $("api-key-prompt-text");
    text.textContent = `保存密钥失败：${e}`;
  }
}

async function onApiKeyChanged(newKey: string) {
  updateApiKeyPrompt();
  if (currentServerStatus === "running" && newKey !== activeApiKey) {
    activeApiKey = newKey;
    try {
      await fetchQRCode();
      const notice = $("qr-notice");
      notice.textContent = "API 密钥已更改，二维码已刷新，请重新扫码。";
      notice.style.display = "block";
    } catch { /* QR refresh failed - fetchQRCode already shows the error */ }
  }
}

// --- Settings ---

function showSettingsStatus(message: string, isError = false) {
  const el = $("settings-status");
  el.textContent = message;
  el.className = isError ? "error" : "";
  if (message) {
    setTimeout(() => {
      el.textContent = "";
      el.className = "";
    }, 3000);
  }
}


function organizeModelSettings() {
  if ($("desktop-subscriptions")) return;
  const modelCard = $("agent-provider-input").closest(".card")!;
  const geminiCard = $("gemini-key-input").closest(".card")!;
  const apiGroup = document.createElement("details");
  apiGroup.className = "card model-settings-card account-group";
  apiGroup.innerHTML = '<summary>API 按量计费<span>密钥与模型配置</span></summary>';
  const subscriptions = document.createElement("section");
  subscriptions.id = "desktop-subscriptions";
  subscriptions.className = "card model-settings-card account-group";
  subscriptions.innerHTML = `<h3>桌面订阅</h3>
    <p class="model-settings-note">使用已安装客户端的账号。可用模型与额度以对应服务为准。</p>
    <details class="model-settings-section" id="workbuddy-connection">
      <summary><span>WorkBuddy 订阅</span><span class="model-settings-caption"><span class="proxy-dot stopped" id="workbuddy-dot"></span>连接管理</span></summary>
      <div class="model-settings-subscription">
        <div class="model-settings-proxy-controls">
          <button type="button" class="btn-sm" id="workbuddy-download">下载 WorkBuddy</button>
          <button type="button" class="btn-sm" id="workbuddy-install" hidden>安装连接组件</button>
          <button type="button" class="btn-sm" id="workbuddy-login" disabled>网页登录</button>
          <button type="button" class="btn-sm" id="workbuddy-test" disabled>测试连接</button>
          <button type="button" class="btn-sm" id="workbuddy-refresh">刷新状态</button>
        </div>
        <span id="workbuddy-account-status" class="sub-status" role="status">正在检测…</span>
        <dl class="subscription-facts">
          <div><dt>当前模型</dt><dd id="workbuddy-model">待测试</dd></div>
          <div><dt>本次消耗</dt><dd id="workbuddy-credits">待测试</dd></div>
          <div><dt>积分余额</dt><dd id="workbuddy-balance">暂未获取</dd></div>
          <div><dt>连接组件</dt><dd id="workbuddy-version">待检测</dd></div>
        </dl>
        <p class="model-settings-note">安装连接组件 → 网页登录 → 测试连接。测试会发送一条简短请求，消耗少量账号积分。</p>
        <button type="button" class="btn-sm" id="workbuddy-quota">在 WorkBuddy 查看额度</button>
      </div>
    </details>`;
  geminiCard.before(modelCard);
  modelCard.after(subscriptions, apiGroup);
  subscriptions.append($("sub-proxy-openai"));
  for (const name of ["gemini", "anthropic"]) {
    const row = $(`sub-proxy-${name}`);
    const card = row.closest(".card")!;
    subscriptions.append(row);
    apiGroup.append(card);
  }
  const gpt = modelCard.querySelector("details")!;
  apiGroup.prepend(gpt);
  for (const id of ["openrouter-key-input", "deepseek-key-input"]) apiGroup.append($(id).closest(".card")!);
  subscriptions.append($("proxy-autostart-toggle").closest(".card")!);
  for (const action of ["download", "login", "install", "test", "quota"] as const) {
    $(`workbuddy-${action}`).addEventListener("click", async () => {
      try {
        await invoke("desktop_account_action", {action});
        if (["login", "install", "test"].includes(action)) {
          $("workbuddy-account-status").textContent = action === "install" ? "正在下载并校验连接组件…" : action === "test" ? "正在测试连接…" : "正在打开官方网页登录…";
          const timer = window.setInterval(async () => {
            await refreshDesktopAccounts();
            if (["verified", "ready", "failed", "install_failed", "missing_cli", "invalid_config"].includes($("workbuddy-account-status").dataset.auth || "")) window.clearInterval(timer);
          }, 3000);
          window.setTimeout(() => window.clearInterval(timer), 305000);
        }
      } catch (error) { $("workbuddy-account-status").textContent = `打开失败：${error}`; }
    });
  }
  $("workbuddy-refresh").addEventListener("click", () => void refreshDesktopAccounts());
  $("refresh-task-models").addEventListener("click", async () => {
    const button = $("refresh-task-models") as HTMLButtonElement;
    button.disabled = true;
    $("task-model-refresh-status").textContent = "正在检测…";
    try {
      const refreshed = await refreshDesktopAccounts();
      document.dispatchEvent(new Event("jerry-models-refresh"));
      $("task-model-refresh-status").textContent = refreshed ? "已刷新" : "刷新失败，请重试";
    } catch { $("task-model-refresh-status").textContent = "刷新失败，请重试"; }
    finally { button.disabled = false; }
  });
}

async function refreshDesktopAccounts() {
  const status = $("workbuddy-account-status");
  const refresh = $("workbuddy-refresh") as HTMLButtonElement;
  refresh.disabled = true;
  try {
    const result = await invoke<{installed: boolean; cached_login: boolean; supported: boolean;
      cli_ready: boolean; cli_version?: string; cli_login?: {status: string; updated_at: number;
      credits?: number; model?: string; balance?: number; progress?: number}}>("desktop_account_status");
    const info = result.cli_login;
    const option = ($("agent-provider-input") as HTMLSelectElement).querySelector<HTMLOptionElement>('option[value="workbuddy"]');
    if (option) {
      const available = result.installed && result.cli_ready && info?.status === "verified";
      option.disabled = !available;
      option.textContent = available ? `WorkBuddy · ${info?.model || "自动"}` : "WorkBuddy（请先连接）";
    }
    const fresh = info && Date.now() / 1000 - info.updated_at < 360;
    const auth = info && (info.status === "verified" || fresh) ? info.status : "";
    const busy = !!fresh && ["starting", "waiting", "testing", "installing"].includes(auth);
    status.dataset.auth = auth;
    ($("workbuddy-login") as HTMLButtonElement).disabled = !result.cli_ready || !result.installed || busy;
    ($("workbuddy-test") as HTMLButtonElement).disabled = !result.cli_ready || !result.installed || busy;
    ($("workbuddy-install") as HTMLButtonElement).hidden = result.cli_ready || !result.installed;
    ($("workbuddy-install") as HTMLButtonElement).disabled = busy;
    ($("workbuddy-download") as HTMLButtonElement).hidden = result.installed;
    ($("workbuddy-quota") as HTMLButtonElement).disabled = !result.installed;
    $("workbuddy-dot").className = `proxy-dot ${auth === "verified" && fresh ? "running" : "stopped"}`;
    status.textContent = !result.supported ? "当前系统暂不支持自动连接"
      : !result.installed ? "未安装 WorkBuddy，请先下载安装。"
      : auth === "installing" ? `正在安装连接组件（${info?.progress ?? 0}%）…`
      : auth === "install_failed" ? "组件下载或校验失败，请重试安装。"
      : !result.cli_ready ? "已安装 WorkBuddy，请安装连接组件。"
      : auth === "verified" ? `${fresh ? "连接测试成功" : "上次测试成功，请测试确认当前登录"} · ${new Date(info!.updated_at * 1000).toLocaleString()}`
      : auth === "testing" ? "正在发送测试请求…"
      : auth === "waiting" ? "请在打开的网页完成登录，完成后自动验证。"
      : auth === "starting" ? "正在打开登录网页…"
      : auth === "failed" ? "连接测试未通过，请重新登录后测试。"
      : auth === "invalid_config" ? "WorkBuddy 版本或账号类型暂不支持，请更新后重试。"
      : "连接组件已就绪，请网页登录后测试连接。";
    $("workbuddy-model").textContent = auth === "verified" ? info?.model || "自动（服务未返回具体型号）" : "待测试";
    $("workbuddy-credits").textContent = auth === "verified" && typeof info?.credits === "number" ? `${info.credits.toFixed(2)} 积分` : "待测试";
    $("workbuddy-balance").textContent = typeof info?.balance === "number" ? `${info.balance} 积分` : "CLI 未提供余额，请在 WorkBuddy 查看";
    $("workbuddy-version").textContent = result.cli_ready ? result.cli_version || "已安装" : "未安装";
    return true;
  } catch { status.textContent = "检测失败，请刷新状态重试"; return false; }
  finally { refresh.disabled = false; }
}

function renderSettings(settings: Settings) {
  organizeModelSettings();
  void refreshDesktopAccounts();
  updateApiKeyPrompt();
  const keyInput = $("gemini-key-input") as HTMLInputElement;
  keyInput.value = settings.gemini_api_key || "";
  keyInput.placeholder = "输入 Gemini API 密钥";

  const openrouterInput = $("openrouter-key-input") as HTMLInputElement;
  openrouterInput.value = settings.openrouter_api_key || "";
  openrouterInput.placeholder = "输入 OpenRouter API 密钥";

  const deepseekInput = $("deepseek-key-input") as HTMLInputElement;
  deepseekInput.value = settings.deepseek_api_key || "";

  const openaiInput = $("openai-key-input") as HTMLInputElement;
  openaiInput.value = settings.openai_api_key || "";
  openaiInput.placeholder = "输入 GPT API 密钥";
  ($("openai-base-input") as HTMLInputElement).value = settings.openai_base_url || "https://api.openai.com/v1";
  ($("openai-model-input") as HTMLInputElement).value = settings.openai_model || "gpt-6.1-terra";
  const cliModel = settings.codex_model || "gpt-6.1-terra";
  const cliSelect = $("codex-model-input") as HTMLSelectElement;
  if (!Array.from(cliSelect.options).some(option => option.value === cliModel)) {
    cliSelect.add(new Option(cliModel, cliModel));
  }
  cliSelect.value = cliModel;
  ($("agent-provider-input") as HTMLSelectElement).value = settings.desktop_provider || "deepseek";

  const anthropicInput = $("anthropic-key-input") as HTMLInputElement;
  anthropicInput.value = settings.anthropic_api_key || "";
  anthropicInput.placeholder = "输入 Anthropic API 密钥";

  renderList(
    "restricted-paths-list",
    settings.restricted_paths,
    (index, newValue) => editItem("restricted_paths", index, newValue),
    (index) => removeItem("restricted_paths", index)
  );
  renderList(
    "forbidden-commands-list",
    settings.forbidden_commands,
    (index, newValue) => editItem("forbidden_commands", index, newValue),
    (index) => removeItem("forbidden_commands", index)
  );

  // Render subscription proxy port inputs
  for (const provider of ["anthropic", "gemini", "openai"] as const) {
    const cfg = settings.provider_auth?.[provider];
    const proxyUrl = cfg?.proxy_url || "";
    const portInput = $(`sub-port-${provider}`) as HTMLInputElement;
    if (proxyUrl) {
      portInput.value = String(portFromUrl(proxyUrl, parseInt(portInput.value, 10)));
    }
  }

  // Proxy auto-start toggle
  const autoStartBtn = $("proxy-autostart-toggle") as HTMLButtonElement;
  const autoStart = settings.proxy_auto_start !== false; // default true
  autoStartBtn.dataset.on = String(autoStart);
  autoStartBtn.textContent = autoStart ? "开启" : "关闭";

  // Poll actual proxy process status so dots/buttons reflect reality on page load
  void refreshAllProxyStatuses();
}

function renderList(
  listId: string,
  items: string[],
  onEdit: (index: number, newValue: string) => void,
  onRemove: (index: number) => void
) {
  const ul = $(listId);
  ul.innerHTML = "";
  items.forEach((item, index) => {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = item;

    const btnGroup = document.createElement("div");
    btnGroup.className = "item-actions";

    const editBtn = document.createElement("button");
    editBtn.textContent = "编辑";
    editBtn.addEventListener("click", () => {
      const input = document.createElement("input");
      input.type = "text";
      input.value = item;
      input.className = "inline-edit";
      li.replaceChild(input, span);
      input.focus();

      const saveBtn = document.createElement("button");
      saveBtn.textContent = "保存";
      saveBtn.addEventListener("click", () => {
        const newVal = input.value.trim();
        if (newVal && newVal !== item) {
          onEdit(index, newVal);
        } else {
          renderSettings(currentSettings!);
        }
      });
      btnGroup.replaceChild(saveBtn, editBtn);

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") saveBtn.click();
        if (e.key === "Escape") renderSettings(currentSettings!);
      });
    });

    const removeBtn = document.createElement("button");
    removeBtn.textContent = "移除";
    removeBtn.addEventListener("click", () => onRemove(index));

    btnGroup.appendChild(editBtn);
    btnGroup.appendChild(removeBtn);
    li.appendChild(span);
    li.appendChild(btnGroup);
    ul.appendChild(li);
  });
}

function addRestrictedPath() {
  const input = $("new-path-input") as HTMLInputElement;
  const value = input.value.trim();
  if (!value || !currentSettings) return;
  if (currentSettings.restricted_paths.includes(value)) {
    showSettingsStatus("该路径已存在", true);
    return;
  }
  currentSettings.restricted_paths.push(value);
  input.value = "";
  renderSettings(currentSettings);
}

function addForbiddenCommand() {
  const input = $("new-command-input") as HTMLInputElement;
  const value = input.value.trim();
  if (!value || !currentSettings) return;
  if (currentSettings.forbidden_commands.includes(value)) {
    showSettingsStatus("该命令已存在", true);
    return;
  }
  currentSettings.forbidden_commands.push(value);
  input.value = "";
  renderSettings(currentSettings);
}

function editItem(listKey: "restricted_paths" | "forbidden_commands", index: number, newValue: string) {
  if (!currentSettings) return;
  if (currentSettings[listKey].includes(newValue)) {
    showSettingsStatus("条目已存在", true);
    renderSettings(currentSettings);
    return;
  }
  currentSettings[listKey][index] = newValue;
  renderSettings(currentSettings);
}

function removeItem(listKey: "restricted_paths" | "forbidden_commands", index: number) {
  if (!currentSettings) return;
  currentSettings[listKey].splice(index, 1);
  renderSettings(currentSettings);
}

function resolveKeyInput(inputId: string): string {
  const input = $(inputId) as HTMLInputElement;
  return input.value.trim();
}

async function saveSettings() {
  if (!currentSettings) return;
  try {
    const url = new URL(resolveKeyInput("openai-base-input"));
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !resolveKeyInput("openai-model-input") || /\s/.test(resolveKeyInput("openai-model-input"))) throw new Error();
  } catch { showSettingsStatus("请填写有效的 HTTPS API 地址和 GPT 模型名称", true); return; }
  currentSettings.gemini_api_key = resolveKeyInput("gemini-key-input");
  currentSettings.openrouter_api_key = resolveKeyInput("openrouter-key-input");
  currentSettings.deepseek_api_key = resolveKeyInput("deepseek-key-input");
  currentSettings.openai_api_key = resolveKeyInput("openai-key-input");
  currentSettings.openai_base_url = resolveKeyInput("openai-base-input").replace(/\/+$/, "");
  currentSettings.openai_model = resolveKeyInput("openai-model-input");
  currentSettings.codex_model = ($("codex-model-input") as HTMLSelectElement).value;
  currentSettings.openai_wire_api = "responses";
  currentSettings.desktop_provider = ($("agent-provider-input") as HTMLSelectElement).value as "deepseek" | "openai" | "codex" | "workbuddy";
  currentSettings.anthropic_api_key = resolveKeyInput("anthropic-key-input");

  // Proxy auto-start
  const autoStartBtn = $("proxy-autostart-toggle") as HTMLButtonElement;
  currentSettings.proxy_auto_start = autoStartBtn.dataset.on === "true";

  // Collect subscription proxy port settings (mode is set by Start/Stop buttons)
  if (!currentSettings.provider_auth) {
    currentSettings.provider_auth = {
      anthropic: { mode: "api_key", proxy_url: "" },
      gemini: { mode: "api_key", proxy_url: "" },
      openai: { mode: "api_key", proxy_url: "" },
    };
  }
  for (const provider of ["anthropic", "gemini", "openai"] as const) {
    const portInput = $(`sub-port-${provider}`) as HTMLInputElement;
    const port = parseInt(portInput.value, 10);
    const proxyUrl = port ? `http://localhost:${port}` : currentSettings.provider_auth[provider]?.proxy_url || "";
    // Preserve existing mode - it's set by Start/Stop actions, not a checkbox
    const existingMode = currentSettings.provider_auth[provider]?.mode ?? "api_key";
    currentSettings.provider_auth[provider] = { mode: existingMode, proxy_url: proxyUrl };
  }
  try {
    await invoke("save_settings", { settings: currentSettings });
    const refreshed = await invoke<Settings>("load_settings");
    currentSettings = refreshed;
    renderSettings(refreshed);
    showSettingsStatus("设置已保存");
    await onApiKeyChanged(refreshed.gemini_api_key);
    // Sync proxy processes to reflect new subscription auth settings
    void syncProxies(refreshed);
  } catch (e) {
    showSettingsStatus(`保存失败：${e}`, true);
  }
}

async function restoreDefaults() {
  try {
    const defaults = await invoke<Settings>("reset_settings");
    currentSettings = defaults;
    renderSettings(defaults);
    showSettingsStatus("已恢复默认设置");
  } catch (e) {
    showSettingsStatus(`恢复默认设置失败：${e}`, true);
  }
}

// --- Away Mode UI ---

function showAwayStatus(elementId: string, message: string, isError = false) {
  const el = $(elementId);
  el.textContent = message;
  el.className = isError ? "away-status error" : "away-status";
  if (message) setTimeout(() => { el.textContent = ""; el.className = "away-status"; }, 3000);
}

async function loadAwayModeUI() {
  try {
    const cfg = await invoke<{ enabled: boolean; has_pin: boolean; auto_engage_minutes: number; idle_timeout_enabled: boolean }>("get_away_mode_config");

    // Enable toggle
    const enableBtn = $("away-enabled-toggle") as HTMLButtonElement;
    enableBtn.dataset.on = String(cfg.enabled);
    enableBtn.textContent = cfg.enabled ? "开启" : "关闭";

    // Idle toggle
    const idleBtn = $("away-idle-toggle") as HTMLButtonElement;
    idleBtn.dataset.on = String(cfg.idle_timeout_enabled);
    idleBtn.textContent = cfg.idle_timeout_enabled ? "开启" : "关闭";

    // Idle minutes
    const idleRow = $("away-idle-minutes-row");
    idleRow.style.display = cfg.idle_timeout_enabled ? "flex" : "none";
    ($("away-idle-minutes") as HTMLInputElement).value = String(cfg.auto_engage_minutes);

    // Engage button enabled only if PIN is set
    ($("engage-away-btn") as HTMLButtonElement).disabled = !cfg.has_pin;
  } catch (e) {
    console.error("Failed to load away mode config:", e);
  }
}

function initAwayModeControls() {
  // Enable toggle
  $("away-enabled-toggle").addEventListener("click", async () => {
    const btn = $("away-enabled-toggle") as HTMLButtonElement;
    const newVal = btn.dataset.on !== "true";
    try {
      await invoke("update_away_mode_settings", { enabled: newVal });
      btn.dataset.on = String(newVal);
      btn.textContent = newVal ? "开启" : "关闭";
    } catch (e) {
      showAwayStatus("away-pin-status", `${e}`, true);
    }
  });

  // Set PIN
  $("set-away-pin-btn").addEventListener("click", async () => {
    const pin = ($("away-pin-input") as HTMLInputElement).value;
    const confirm = ($("away-pin-confirm") as HTMLInputElement).value;
    if (pin !== confirm) {
      showAwayStatus("away-pin-status", "两次输入的 PIN 不一致", true);
      return;
    }
    try {
      await invoke("set_away_pin", { pin });
      showAwayStatus("away-pin-status", "PIN 设置成功");
      ($("away-pin-input") as HTMLInputElement).value = "";
      ($("away-pin-confirm") as HTMLInputElement).value = "";
      ($("engage-away-btn") as HTMLButtonElement).disabled = false;
    } catch (e) {
      showAwayStatus("away-pin-status", `${e}`, true);
    }
  });

  // Set emergency PIN
  $("set-emergency-pin-btn").addEventListener("click", async () => {
    const pin = ($("emergency-pin-input") as HTMLInputElement).value;
    const confirm = ($("emergency-pin-confirm") as HTMLInputElement).value;
    if (pin !== confirm) {
      showAwayStatus("emergency-pin-status", "两次输入的 PIN 不一致", true);
      return;
    }
    try {
      await invoke("set_emergency_pin", { pin });
      showAwayStatus("emergency-pin-status", "应急 PIN 已设置");
      ($("emergency-pin-input") as HTMLInputElement).value = "";
      ($("emergency-pin-confirm") as HTMLInputElement).value = "";
    } catch (e) {
      showAwayStatus("emergency-pin-status", `${e}`, true);
    }
  });

  // Idle toggle
  $("away-idle-toggle").addEventListener("click", async () => {
    const btn = $("away-idle-toggle") as HTMLButtonElement;
    const newVal = btn.dataset.on !== "true";
    try {
      await invoke("update_away_mode_settings", { idle_timeout_enabled: newVal });
      btn.dataset.on = String(newVal);
      btn.textContent = newVal ? "开启" : "关闭";
      $("away-idle-minutes-row").style.display = newVal ? "flex" : "none";
    } catch (e) {
      showAwayStatus("away-pin-status", `${e}`, true);
    }
  });

  // Stepper buttons for idle minutes
  function getIdleMinutes(): number {
    return parseInt(($("away-idle-minutes") as HTMLInputElement).value || "5", 10);
  }
  function setIdleMinutes(val: number) {
    ($("away-idle-minutes") as HTMLInputElement).value = String(Math.max(1, Math.min(120, val)));
  }
  $("idle-minutes-dec").addEventListener("click", () => setIdleMinutes(getIdleMinutes() - 1));
  $("idle-minutes-inc").addEventListener("click", () => setIdleMinutes(getIdleMinutes() + 1));

  // Save idle minutes
  $("save-idle-minutes-btn").addEventListener("click", async () => {
    const val = getIdleMinutes();
    if (isNaN(val) || val < 1) return;
    try {
      await invoke("update_away_mode_settings", { auto_engage_minutes: val });
      showAwayStatus("away-pin-status", "空闲时间已保存");
    } catch (e) {
      showAwayStatus("away-pin-status", `${e}`, true);
    }
  });

  // Engage button (disengage happens via the overlay PIN pad)
  $("engage-away-btn").addEventListener("click", async () => {
    try {
      await invoke("engage_away_mode");
    } catch (e) {
      showAwayStatus("away-pin-status", `${e}`, true);
    }
  });
}

// --- Skills Page ---

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

interface SkillInfo {
  name: string;
  description: string;
  version: string;
  skill_type: string;
  enabled: boolean;
  has_scripts: boolean;
}

interface WorkflowInfo {
  name: string;
  filename: string;
  content: string;
}

let skillsLoading = false;

async function loadSkills() {
  const listEl = $("skills-list");
  const emptyEl = $("skills-empty");
  if (!listEl || !emptyEl || skillsLoading) return;
  skillsLoading = true;
  emptyEl.style.display = "none";
  if (!listEl.children.length) {
    listEl.innerHTML = '<p class="skill-description">正在加载电脑工具…</p>';
  }

  try {
    const skills = await invoke<SkillInfo[]>("proxy_get", { path: "/api/skills" });
    if (!skills || skills.length === 0) {
      listEl.innerHTML = "";
      emptyEl.style.display = "block";
      return;
    }
    emptyEl.style.display = "none";

    const badgeClass: Record<string, string> = {
      prompt: "badge-prompt",
      workflow: "badge-workflow",
      python: "badge-python",
      mixed: "badge-mixed",
    };

    listEl.innerHTML = skills
      .map(
        (s) => `
      <div class="skill-card">
        <div class="skill-info">
          <div class="skill-header">
            <span class="skill-name">${escapeHtml(s.name)}</span>
            <span class="skill-type-badge ${badgeClass[s.skill_type] || ""}">${escapeHtml(s.skill_type)}</span>
          </div>
          <div class="skill-description">${escapeHtml(s.description)}</div>
        </div>
        <div class="skill-actions">
          ${s.enabled && (["connect-qq-mail", "connect-xiaohongshu", "iphone-mirroring-helper"].includes(s.name) || /^connect-ugc-[a-f0-9]{32}$/.test(s.name)) ? `<button class="btn-sm" data-run-skill="${escapeHtml(s.name)}">调用</button>` : ""}
          <button class="btn-sm skill-view-btn" data-skill="${escapeHtml(s.name)}">查看</button>
          <label class="skill-toggle">
            <input type="checkbox" data-skill="${escapeHtml(s.name)}" ${s.enabled ? "checked" : ""} />
            <span class="toggle-track"></span>
            <span class="skill-toggle-label">${s.enabled ? "已启用" : "已禁用"}</span>
          </label>
        </div>
        <div class="skill-conflict-warning" style="display:none"></div>
      </div>
      <div class="skill-editor" id="skill-editor-${escapeHtml(s.name)}" style="display:none">
        <div class="skill-editor-tabs">
          <button class="skill-tab active" data-tab="md" data-skill-tab="${escapeHtml(s.name)}">SKILL.md</button>
          ${s.has_scripts ? `<button class="skill-tab" data-tab="scripts" data-skill-tab="${escapeHtml(s.name)}">脚本</button>` : ""}
        </div>
        <div class="skill-tab-content" id="skill-tab-md-${escapeHtml(s.name)}">
          <textarea class="skill-editor-textarea" id="skill-textarea-${escapeHtml(s.name)}" rows="12"></textarea>
          <div class="skill-editor-controls">
            <span class="skill-editor-status" id="skill-status-${escapeHtml(s.name)}"></span>
            <button class="btn-sm" data-skill-close="${escapeHtml(s.name)}">关闭</button>
            <button class="btn-sm btn-accent" data-skill-save="${escapeHtml(s.name)}">保存</button>
          </div>
        </div>
        <div class="skill-tab-content" id="skill-tab-scripts-${escapeHtml(s.name)}" style="display:none">
          <div class="skill-scripts-list" id="skill-scripts-${escapeHtml(s.name)}">正在加载脚本…</div>
          <div class="skill-editor-controls">
            <button class="btn-sm" data-skill-close="${escapeHtml(s.name)}">关闭</button>
          </div>
        </div>
      </div>`)
      .join("");

    // Attach toggle handlers
    listEl.querySelectorAll<HTMLButtonElement>("[data-run-skill]").forEach(button => {
      button.onclick = () => document.dispatchEvent(new CustomEvent("jerry-run-skill", { detail: `请使用 ${button.dataset.runSkill} Skill，执行连接或打开应用并检查状态，不操作账号内容。` }));
    });
    const restartBanner = $("skill-restart-banner");
    listEl.querySelectorAll("input[data-skill]").forEach((input) => {
      input.addEventListener("change", async (e) => {
        const checkbox = e.target as HTMLInputElement;
        const skillName = checkbox.dataset.skill!;
        const action = checkbox.checked ? "enable" : "disable";
        try {
          const resp = await invoke<{ warnings?: string[] }>("proxy_post", { path: `/api/skills/${skillName}/${action}` });
          const label = checkbox.closest(".skill-toggle")?.querySelector(".skill-toggle-label");
          if (label) label.textContent = checkbox.checked ? "已启用" : "已禁用";
          if (restartBanner) restartBanner.classList.add("visible");
          // Show conflict warnings when enabling
          const warnEl = checkbox.closest(".skill-card")?.querySelector(".skill-conflict-warning") as HTMLElement | null;
          if (warnEl) {
            if (resp.warnings && resp.warnings.length > 0) {
              warnEl.innerHTML = resp.warnings.map((w) => `<p>${escapeHtml(w)}</p>`).join("");
              warnEl.style.display = "block";
            } else {
              warnEl.innerHTML = "";
              warnEl.style.display = "none";
            }
          }
        } catch {
          checkbox.checked = !checkbox.checked;
        }
      });
    });

    // Attach tab switching
    listEl.querySelectorAll(".skill-tab").forEach((tab) => {
      tab.addEventListener("click", async () => {
        const el = tab as HTMLElement;
        const skillName = el.dataset.skillTab!;
        const tabName = el.dataset.tab!;

        // Switch active tab
        listEl.querySelectorAll(`.skill-tab[data-skill-tab="${skillName}"]`).forEach((t) => t.classList.remove("active"));
        el.classList.add("active");

        // Show/hide content - load async content before swapping to avoid jitter
        const mdPanel = $(`skill-tab-md-${skillName}`);
        const scriptsPanel = $(`skill-tab-scripts-${skillName}`);

        if (tabName === "scripts" && scriptsPanel) {
          const scriptsList = $(`skill-scripts-${skillName}`);
          if (scriptsList && scriptsList.textContent === "正在加载脚本…") {
            try {
              const resp = await invoke<{ workflows: WorkflowInfo[] }>("proxy_get", {
                path: `/api/skills/${skillName}/workflows`,
              });
              if (resp.workflows.length === 0) {
                scriptsList.innerHTML = "<p class=\"skill-description\">暂无脚本。</p>";
              } else {
                scriptsList.innerHTML = resp.workflows
                  .map((w) => {
                    const isPy = w.filename.endsWith(".py");
                    return `<div class="workflow-item">
                    <div class="workflow-header">
                      <span class="workflow-name">${escapeHtml(w.name)}</span>
                      <span class="workflow-filename">${isPy ? "python" : "yaml"} &mdash; ${escapeHtml(w.filename)}</span>
                    </div>
                    <pre class="workflow-yaml">${escapeHtml(w.content)}</pre>
                  </div>`;
                  })
                  .join("");
              }
            } catch {
              scriptsList!.innerHTML = "<p class=\"skill-description\">脚本加载失败。</p>";
            }
          }
          // Content ready - now swap panels atomically
          if (mdPanel) mdPanel.style.display = "none";
          scriptsPanel.style.display = "block";
        } else {
          if (scriptsPanel) scriptsPanel.style.display = "none";
          if (mdPanel) mdPanel.style.display = tabName === "md" ? "block" : "none";
        }
      });
    });

    // Attach View button handlers
    listEl.querySelectorAll(".skill-view-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const skillName = (btn as HTMLElement).dataset.skill!;
        const editorEl = $(`skill-editor-${skillName}`);
        const textareaEl = $(`skill-textarea-${skillName}`) as HTMLTextAreaElement | null;
        if (!editorEl || !textareaEl) return;

        if (editorEl.style.display !== "none") {
          editorEl.style.display = "none";
          (btn as HTMLElement).textContent = "查看";
          return;
        }

        try {
          const resp = await invoke<{ content: string }>("proxy_get", { path: `/api/skills/${skillName}` });
          textareaEl.value = resp.content;
          editorEl.style.display = "block";
          (btn as HTMLElement).textContent = "隐藏";
        } catch {
          editorEl.style.display = "block";
          textareaEl.value = "技能内容加载失败。";
        }
      });
    });

    // Attach Close button handlers
    listEl.querySelectorAll("[data-skill-close]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const skillName = (btn as HTMLElement).dataset.skillClose!;
        const editorEl = $(`skill-editor-${skillName}`);
        const viewBtn = listEl.querySelector(`.skill-view-btn[data-skill="${skillName}"]`);
        if (editorEl) editorEl.style.display = "none";
        if (viewBtn) viewBtn.textContent = "查看";
      });
    });

    // Attach Save button handlers
    listEl.querySelectorAll("[data-skill-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const skillName = (btn as HTMLElement).dataset.skillSave!;
        const textareaEl = $(`skill-textarea-${skillName}`) as HTMLTextAreaElement | null;
        const statusEl = $(`skill-status-${skillName}`);
        if (!textareaEl) return;

        try {
          await invoke("proxy_put", {
            path: `/api/skills/${skillName}`,
            body: { content: textareaEl.value },
          });
          if (statusEl) {
            statusEl.textContent = "已保存";
            statusEl.className = "skill-editor-status saved";
            setTimeout(() => { statusEl.textContent = ""; }, 2000);
          }
        } catch (e) {
          if (statusEl) {
            statusEl.textContent = `错误：${e}`;
            statusEl.className = "skill-editor-status error";
          }
        }
      });
    });
  } catch {
    listEl.innerHTML = '<p class="skill-description">暂时无法加载电脑工具，请确认这台电脑的服务已启动。 <button class="btn btn-secondary" id="skills-retry">重试</button></p>';
    emptyEl.style.display = "none";
    $("skills-retry")?.addEventListener("click", () => void loadSkills());
  } finally {
    skillsLoading = false;
  }
}

// Restore an existing service after HMR; otherwise start once on app open.
async function restoreOrStartServer() {
  // Check if server is already running (e.g. after a UI refresh)
  try {
    const alreadyHealthy = await invoke<boolean>("check_server_health");
    if (alreadyHealthy) {
      updateStatus("running");
      startBtn().disabled = true;
      stopBtn().disabled = false;
      activeApiKey = currentSettings?.gemini_api_key || "";
      showConnectionInfo();
      const wasForgetPending = pendingForgetRevoke;
      pendingForgetRevoke = false;
      try { await fetchQRCode(true); } catch { /* QR fetch failed - error shown in placeholder */ }
      startConnectionInfoPolling(wasForgetPending ? 1000 : 5000);
      startDevicesPolling();
    } else {
      await startServer();
    }
  } catch (error) {
    updateStatus("error", String(error));
  }

}

// --- Initialization ---

window.addEventListener("DOMContentLoaded", async () => {
  try { navigateTo(sessionStorage.getItem('jerry-current-page') || 'cloud'); } catch { /* Keep the initial page. */ }
  setupLocalChat();
  setupLocalChat("cloud-chat", "/api/cloud/remote/api/local-chat", true);
  setupCloudLayout();
  setupCloudFullscreen();
  setupCloudTasks(navigateTo);
  setupScheduledTasks(navigateTo);
  setupInbox(navigateTo);
  setupConnections(navigateTo);
  setupWorkSkills(navigateTo);
  setupDemonstrations();
  setupFeishuTasks();
  const installedTools = document.querySelector<HTMLDetailsElement>(".work-installed");
  installedTools?.addEventListener("toggle", () => {
    if (installedTools.open) void loadSkills();
  });
  if (installedTools?.open) void loadSkills();
  updateStatus("stopped");
  void refreshMacReadiness();
  document.getElementById("mac-readiness-refresh")?.addEventListener("click", () => void refreshMacReadiness());

  // First-launch setup - runs GPU detection + dependency installation if needed
  // Non-blocking: runs in background so window close always works
  {
    const setupStatus = document.getElementById("setup-status");

    // Register progress listener BEFORE invoking (events stream during the invoke)
    listen<string>("setup-progress", (event) => {
      if (setupStatus) {
        try {
          const data = JSON.parse(event.payload);
          setupStatus.textContent = data.message || event.payload;
        } catch {
          setupStatus.textContent = event.payload;
        }
      }
    });

    invoke<string>("run_first_launch_setup")
      .then((result) => {
        if (result !== "ready" && setupStatus) {
          setupStatus.textContent = result === "manual" ? "Mac 依赖需要手动准备，请运行 mac-doctor.sh。" : "准备完成。";
        }
      })
      .catch((e) => {
        console.warn("First-launch setup error (non-fatal):", e);
        if (setupStatus) {
          setupStatus.textContent = "已跳过准备。";
        }
      });
  }

  // Ensure Python dependencies are installed (macOS/Linux first launch, or Windows NSIS fallback).
  // Disables the Start Server button until deps are verified/installed.
  // Shows a full-screen overlay with progress when installation is needed.
  {
    const overlay = document.getElementById("setup-overlay");
    const statusEl = document.getElementById("setup-status");
    const detailEl = document.getElementById("setup-detail");
    const progressBar = document.getElementById("setup-progress-bar");
    const hintEl = document.getElementById("setup-hint");
    const sBtn = document.getElementById("start-btn") as HTMLButtonElement | null;

    const showOverlay = () => {
      if (overlay) overlay.style.display = "flex";
    };
    const hideOverlay = (delay = 0) => {
      setTimeout(() => {
        if (overlay) overlay.style.display = "none";
      }, delay);
    };

    // Progress bar stages: gpu-detect=10%, installing=20%, progress=20-90%, done=100%
    const setProgress = (pct: number) => {
      if (progressBar) progressBar.style.width = `${pct}%`;
    };
    let progressPct = 0;

    listen<string>("dep-install-progress", (event) => {
      try {
        const data = JSON.parse(event.payload);
        showOverlay();

        if (data.stage === "gpu-detect") {
          if (statusEl) statusEl.textContent = data.message;
          setProgress(10);
        } else if (data.stage === "installing") {
          if (statusEl) statusEl.textContent = data.message;
          if (hintEl) hintEl.textContent = data.detail;
          setProgress(20);
          progressPct = 20;
        } else if (data.stage === "progress") {
          if (statusEl) statusEl.textContent = data.message;
          if (detailEl) detailEl.textContent = data.detail;
          // Slowly increment progress bar during uv output (caps at 90%)
          progressPct = Math.min(90, progressPct + 0.5);
          setProgress(progressPct);
        } else if (data.stage === "done") {
          if (statusEl) statusEl.textContent = data.message;
          if (detailEl) detailEl.textContent = "";
          if (hintEl) hintEl.textContent = "";
          setProgress(100);
          hideOverlay(2000);
        } else if (data.stage === "error") {
          if (statusEl) statusEl.textContent = data.message;
          if (detailEl) detailEl.textContent = data.detail;
          if (hintEl) hintEl.textContent = "你仍可以尝试启动服务。";
          setProgress(0);
          hideOverlay(5000);
        }
      } catch {
        // Fallback for non-JSON payloads
        showOverlay();
        if (statusEl) statusEl.textContent = event.payload;
      }
    });

    if (sBtn) sBtn.disabled = true;
    invoke<string>("ensure_dependencies_installed")
      .then((result) => {
        if (result === "manual") {
          if (statusEl) statusEl.textContent = "Mac 依赖尚未验证，请运行 bash scripts/mac-doctor.sh。";
          hideOverlay();
        } else if (result === "ready") {
          // Already installed - don't show overlay at all
        } else if (statusEl) {
          statusEl.textContent = "依赖已就绪。";
          setProgress(100);
          hideOverlay(2000);
        }
        if (sBtn) sBtn.disabled = false;
      })
      .catch((e) => {
        console.error("Dependency install failed:", e);
        showOverlay();
        if (statusEl) statusEl.textContent = "依赖安装失败。";
        if (detailEl) detailEl.textContent = String(e);
        if (hintEl) hintEl.textContent = "仍可尝试启动服务，应用将在下次启动时重试。";
        setProgress(0);
        if (sBtn) sBtn.disabled = false;
      });
  }

  // Fork development builds have no signed jerry助手 update feed. Never fetch or
  // install an upstream Contop release over this app.

  $("settings-open-guide").addEventListener("click", () => navigateTo("setup"));
  $("guide-back-settings").addEventListener("click", () => {
    (document.querySelector('.nav-item[data-page="settings"]') as HTMLButtonElement)?.click();
  });

  // Page navigation - refresh settings data when entering Settings page
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const page = (btn as HTMLElement).dataset.page;
      if (page) {
        navigateTo(page);
        if (page === "settings") {
          try {
            const settings = await invoke<Settings>("load_settings");
            currentSettings = settings;
            renderSettings(settings);
          } catch {
            // Use cached settings
          }
          loadAwayModeUI();
        }
        if (page === "skills") {
          await loadSkills();
        }
        if (page === "devices") {
          await pollDevices();
        }
      }
    });
  });

  // Server controls
  startBtn().addEventListener("click", startServer);
  stopBtn().addEventListener("click", stopServer);
  restartBtn().addEventListener("click", restartServer);

  // Away Mode controls
  initAwayModeControls();

  // Proxy auto-start toggle
  $("proxy-autostart-toggle").addEventListener("click", () => {
    const btn = $("proxy-autostart-toggle") as HTMLButtonElement;
    const newVal = btn.dataset.on !== "true";
    btn.dataset.on = String(newVal);
    btn.textContent = newVal ? "开启" : "关闭";
  });

  // Subscription proxy controls: Start/Stop/Test per provider
  for (const provider of ["anthropic", "gemini", "openai"] as const) {
    $(`sub-start-${provider}`).addEventListener("click", async () => {
      const statusEl = $(`sub-status-${provider}`);
      const portInput = $(`sub-port-${provider}`) as HTMLInputElement;
      const port = parseInt(portInput.value, 10) || undefined;
      userStoppedProxies.delete(provider);
      try {
        await invoke("start_proxy", { provider, port });
        updateProxyStatusUI(provider, "starting");
        // Set mode to cli_proxy and persist the port
        if (currentSettings?.provider_auth) {
          currentSettings.provider_auth[provider] = {
            mode: "cli_proxy",
            proxy_url: `http://localhost:${port ?? portInput.value}`,
          };
          void invoke("save_settings", { settings: currentSettings }).catch(() => { });
        }
        statusEl.textContent = "正在启动…";
        statusEl.className = "sub-status";
        updateApiKeyPrompt();
        // Verify actual health after proxy has time to bind its port (fast + slow check)
        const checkHealth = async () => {
          try {
            const r = await readProxyStatus(provider);
            const s = r.status as "running" | "stopped" | "degraded" | "starting";
            updateProxyStatusUI(provider, s);
            if (s === "running") {
              statusEl.textContent = "已连接";
              statusEl.className = "sub-status sub-ok";
            } else if (s === "stopped" || s === "degraded") {
              statusEl.textContent = s === "degraded" ? "CLI 会话失败" : "进程已退出，请检查日志";
              statusEl.className = "sub-status sub-error";
            }
            // "starting" - leave "Launching…" text, next check will resolve
          } catch { /* */ }
        };
        setTimeout(() => { void checkHealth(); void notifyProxyChange(); }, 2000);
        setTimeout(() => void checkHealth(), 5000);
      } catch (e) {
        statusEl.textContent = String(e).split(":").pop()?.trim() || "启动失败";
        statusEl.className = "sub-status sub-error";
      }
    });

    $(`sub-stop-${provider}`).addEventListener("click", async () => {
      const statusEl = $(`sub-status-${provider}`);
      try {
        await invoke("stop_proxy", { provider });
        userStoppedProxies.add(provider);
      } catch {
        // stop_proxy failed - don't add to Set so watchdog can still manage it
      }
      // Set mode back to api_key
      if (currentSettings?.provider_auth) {
        currentSettings.provider_auth[provider].mode = "api_key";
        void invoke("save_settings", { settings: currentSettings }).catch(() => { });
      }
      updateProxyStatusUI(provider, "stopped");
      updateApiKeyPrompt();
      statusEl.textContent = "已停止";
      statusEl.className = "sub-status";
      void notifyProxyChange();
      setTimeout(() => { statusEl.textContent = ""; }, 2000);
    });

    $(`sub-test-${provider}`).addEventListener("click", async () => {
      const statusEl = $(`sub-status-${provider}`);
      statusEl.textContent = "正在测试…";
      statusEl.className = "sub-status";
      try {
        const result = await invoke<{ status: string; message?: string }>("proxy_post", {
          path: "/api/provider-health",
          body: { provider },
        });
        if (result.status === "ok") {
          statusEl.textContent = "已连接";
          statusEl.className = "sub-status sub-ok";
        } else {
          statusEl.textContent = result.message ?? "错误";
          statusEl.className = "sub-status sub-error";
        }
      } catch (e) {
        statusEl.textContent = String(e).includes("running") ? "服务未运行" : "无法连接";
        statusEl.className = "sub-status sub-error";
      }
      setTimeout(() => { statusEl.textContent = ""; statusEl.className = "sub-status"; }, 5000);
    });
  }

  // Settings controls
  $("add-path-btn").addEventListener("click", addRestrictedPath);
  $("add-command-btn").addEventListener("click", addForbiddenCommand);
  $("save-settings-btn").addEventListener("click", saveSettings);
  $("sync-cloud-model-btn").addEventListener("click", async () => {
    const button = $("sync-cloud-model-btn") as HTMLButtonElement;
    button.disabled = true;
    try {
      const result = await invoke<{ok: boolean; error?: string}>("proxy_post", {path: "/api/cloud/model-config", body: {}});
      showSettingsStatus(result.ok ? "已将保存的模型配置同步到云电脑" : result.error || "同步未完成", !result.ok);
    } catch { showSettingsStatus("云电脑暂时无法同步，请稍后重试", true); }
    finally { button.disabled = false; }
  });
  $("restore-defaults-btn").addEventListener("click", restoreDefaults);
  $("toggle-key-visibility").addEventListener("click", () => {
    const input = $("gemini-key-input") as HTMLInputElement;
    const btn = $("toggle-key-visibility") as HTMLButtonElement;
    if (input.type === "password") {
      input.type = "text";
      btn.textContent = "隐藏";
    } else {
      input.type = "password";
      btn.textContent = "显示";
    }
  });

  $("toggle-openrouter-visibility").addEventListener("click", () => {
    const input = $("openrouter-key-input") as HTMLInputElement;
    const btn = $("toggle-openrouter-visibility") as HTMLButtonElement;
    if (input.type === "password") {
      input.type = "text";
      btn.textContent = "隐藏";
    } else {
      input.type = "password";
      btn.textContent = "显示";
    }
  });

  $("toggle-openai-visibility").addEventListener("click", () => {
    const input = $("openai-key-input") as HTMLInputElement;
    const btn = $("toggle-openai-visibility") as HTMLButtonElement;
    if (input.type === "password") {
      input.type = "text";
      btn.textContent = "隐藏";
    } else {
      input.type = "password";
      btn.textContent = "显示";
    }
  });

  $("toggle-anthropic-visibility").addEventListener("click", () => {
    const input = $("anthropic-key-input") as HTMLInputElement;
    const btn = $("toggle-anthropic-visibility") as HTMLButtonElement;
    if (input.type === "password") {
      input.type = "text";
      btn.textContent = "隐藏";
    } else {
      input.type = "password";
      btn.textContent = "显示";
    }
  });

  // API key prompt handlers
  $("prompt-key-save").addEventListener("click", savePromptApiKey);
  $("prompt-key-toggle").addEventListener("click", () => {
    const input = $("prompt-key-input") as HTMLInputElement;
    const btn = $("prompt-key-toggle") as HTMLButtonElement;
    if (input.type === "password") {
      input.type = "text";
      btn.textContent = "隐藏";
    } else {
      input.type = "password";
      btn.textContent = "显示";
    }
  });

  // Forget connection button
  $("forget-connection-btn").addEventListener("click", async () => {
    if (!await appConfirm("要忘记已配对设备吗？手机端需要重新扫描二维码。")) return;
    await performForgetCleanup();
  });

  // Manual details toggle
  $("pairing-code-create").addEventListener("click", async () => {
    const button = $("pairing-code-create") as HTMLButtonElement;
    const result = $("pairing-code-result");
    button.disabled = true;
    try {
      const value = await invoke<{code?: string; detail?: string}>("proxy_post", {path: "/api/pairing-code", body: {}});
      result.textContent = value.code ? `${value.code}\n5 分钟内有效，使用后失效。请勿分享给他人。` : value.detail || '生成失败，请确认服务与中继已启动。';
    } catch { result.textContent = '生成失败，请确认服务与中继已启动。'; }
    finally { button.disabled = false; }
  });

  $("manual-details-toggle").addEventListener("click", () => {
    const details = $("manual-details");
    const btn = $("manual-details-toggle") as HTMLButtonElement;
    if (details.style.display === "none") {
      details.style.display = "";
      btn.textContent = "收起手动配对信息";
    } else {
      details.style.display = "none";
      btn.textContent = "无法扫码？手动输入";
    }
  });

  // Copy token to clipboard
  $("copy-token-btn").addEventListener("click", () => {
    const tokenEl = $("manual-token");
    const text = tokenEl.textContent ?? "";
    if (text && text !== "-") {
      navigator.clipboard.writeText(text);
      const btn = $("copy-token-btn") as HTMLButtonElement;
      btn.textContent = "已复制";
      setTimeout(() => { btn.textContent = "复制"; }, 1500);
    }
  });

  // Temp QR button - start tunnel on demand, then generate a temp QR code.
  // Also handles "Show QR" re-display when temp device already connected.
  $("temp-qr-btn").addEventListener("click", async () => {
    const btn = $("temp-qr-btn") as HTMLButtonElement;
    const notice = $("qr-notice");

    // "Show QR" mode: tunnel already active, just re-show the existing QR image
    if (showingTempQR && currentBlobUrl) {
      qrImage().src = currentBlobUrl;
      qrImage().style.display = "block";
      qrPlaceholder().style.display = "none";
      $("paired-status").style.display = "none";
      btn.style.display = "none";
      $("cancel-temp-qr-btn").style.display = "";
      notice.textContent = "临时二维码将在 4 小时后过期，可使用设备扫码建立临时会话。";
      notice.style.display = "block";
      return;
    }

    showingTempQR = true;
    minClientsSinceTempQR = lastKnownClients;
    tempDeviceConnected = false;
    btn.disabled = true;
    btn.textContent = "正在启动隧道…";
    $("paired-status").style.display = "none";

    try {
      // Start the Cloudflare tunnel on demand (may take up to 30s on first run)
      await invoke("start_tunnel");
      btn.textContent = "正在生成二维码…";
      await fetchQRCode(true, "temp");
      btn.style.display = "none";
      $("cancel-temp-qr-btn").style.display = "";
      notice.textContent = "临时二维码将在 4 小时后过期，可使用设备扫码建立临时会话。";
      notice.style.display = "block";
      // Poll faster while waiting for temp device to scan
      startConnectionInfoPolling(2000);
    } catch (e) {
      showingTempQR = false;
      btn.disabled = false;
      btn.textContent = "生成临时二维码";
      notice.textContent = `生成临时二维码失败：${e}`;
      notice.style.display = "block";
    }
  });

  // Cancel temp QR - switch back to permanent QR mode
  $("cancel-temp-qr-btn").addEventListener("click", async () => {
    showingTempQR = false;
    tempDeviceConnected = false;
    minClientsSinceTempQR = 0;

    const cancelBtn = $("cancel-temp-qr-btn");
    cancelBtn.style.display = "none";

    const tempBtn = $("temp-qr-btn") as HTMLButtonElement;
    tempBtn.textContent = "生成临时二维码";
    tempBtn.disabled = false;
    tempBtn.style.display = "";

    const notice = $("qr-notice");
    notice.style.display = "none";

    // Regenerate the permanent QR
    try { await fetchQRCode(true); } catch { /* server may have stopped */ }
    // Revert to normal polling
    startConnectionInfoPolling();
  });

  // Setup page external links
  const openExternal = async (url: string) => {
    const { open } = await import("@tauri-apps/plugin-shell");
    await open(url);
  };

  $("tailscale-signup-link").addEventListener("click", () => openExternal("https://login.tailscale.com/start"));
  $("tailscale-download-link").addEventListener("click", () => openExternal("https://tailscale.com/download"));
  $("docker-download-link").addEventListener("click", () => openExternal("https://www.docker.com/products/docker-desktop/"));

  // Load settings and check API key on startup
  try {
    const settings = await invoke<Settings>("load_settings");
    currentSettings = settings;
    updateApiKeyPrompt();
    renderSettings(settings);
  } catch {
    updateApiKeyPrompt();
  }

  await restoreOrStartServer();

  // NOTE: Do NOT register onCloseRequested here. Tauri v2 automatically calls
  // api.prevent_close() when ANY JS listener exists for the close-requested event,
  // which prevents the native window close and requires JS to call window.destroy()
  // via IPC. If the Rust ExitRequested handler blocks the event loop (e.g. waiting
  // for child processes to die), the IPC response never arrives → deadlock.
  // Timer cleanup is unnecessary since the process is exiting.
});
