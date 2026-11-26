import { invoke } from "@tauri-apps/api/core";
import { targetPath, type ExecutionTarget } from "./cloud-tasks";

type Connection = { id: string; name: string; aliases: string[]; url: string; skill: string; has_credentials: boolean; enabled: boolean; message: string; browser_mode?: string; checked_at?: number };
type Result = { ok: boolean; error?: string; message?: string; item?: Connection };

export function setupCustomConnections(run: (text: string, target?: ExecutionTarget) => Promise<void>) {
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const form = el<HTMLFormElement>("custom-connection-form");
  const panel = el<HTMLDialogElement>("custom-connection-editor");
  const editorStatus = el("custom-editor-status");
  const status = el("custom-form-status"), list = el("custom-connections");
  const username = el<HTMLInputElement>("custom-username"), password = el<HTMLInputElement>("custom-password");
  const mode = el<HTMLSelectElement>("custom-login-mode"), credentials = el<HTMLFieldSetElement>("custom-credentials");
  const dialog = el<HTMLDialogElement>("custom-fill-confirm");
  let fillTarget: Connection | null = null;
  let fillEnvironment: ExecutionTarget = "local";
  const destination = el<HTMLSelectElement>("custom-environment");
  const creationTarget = (): ExecutionTarget => destination.value === "cloud" ? "cloud" : "local";
  let pendingAction = "fill";
  let last = "", polling = false, saving = false;
  function clearSecrets() { username.value = ""; password.value = ""; }
  function modeChanged() {
    credentials.hidden = credentials.disabled = mode.value !== "password";
    username.required = password.required = mode.value === "password";
    if (credentials.disabled) clearSecrets();
  }
  mode.onchange = modeChanged;
  el("custom-create").onclick = () => { editorStatus.textContent = ""; panel.showModal(); };
  const closeEditor = () => { if (!saving) panel.close(); };
  el("custom-cancel").onclick = closeEditor;
  el("custom-close").onclick = closeEditor;
  panel.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  panel.addEventListener("close", () => {
    clearSecrets(); form.reset(); destinationChanged(); editorStatus.textContent = "";
    el("custom-create").focus();
  });
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    saving = true;
    const target = creationTarget();
    destination.disabled = true;
    for (const id of ["custom-save", "custom-cancel", "custom-close"]) el<HTMLButtonElement>(id).disabled = true;
    el("custom-save").textContent = "正在创建…";
    editorStatus.textContent = target === "cloud" ? "正在保存云端连接…" : "正在保存。如 macOS 弹出钥匙串提示，请在系统窗口处理。";
    const body = {
      name: el<HTMLInputElement>("custom-name").value.trim(),
      aliases: el<HTMLInputElement>("custom-aliases").value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      url: el<HTMLInputElement>("custom-url").value.trim(), login_mode: mode.value,
      username: username.value, password: password.value,
    };
    try {
      const pending = invoke<Result>("proxy_post", { path: targetPath("/api/custom-connections", target), body });
      clearSecrets();
      const result = await pending;
      if (!result.ok) { editorStatus.textContent = result.error || "创建失败，请检查填写信息。"; return; }
      status.textContent = `已为「${result.item!.name}」创建 Skill，尚未验证登录。在对话中提到它，或点击下面的打开按钮即可使用。`;
      panel.close(); last = ""; await refresh();
    } catch { editorStatus.textContent = "未收到保存结果，请关闭弹窗查看连接列表再重试，避免重复创建。密码已清除。"; await refresh(); }
    finally {
      body.username = ""; body.password = ""; clearSecrets(); saving = false; destination.disabled = false;
      for (const id of ["custom-save", "custom-cancel", "custom-close"]) el<HTMLButtonElement>(id).disabled = false;
      el("custom-save").textContent = "创建连接";
    }
  };
  const action = (label: string, fn: () => void) => {
    const b = document.createElement("button"); b.textContent = label; b.onclick = fn; return b;
  };
  async function command(path: string, environment: ExecutionTarget) {
    try {
      const result = await invoke<Result>("proxy_post", { path: targetPath(path, environment) });
      status.textContent = (result.ok ? result.message : result.error) || "操作已完成。";
      last = ""; await refresh();
    } catch { status.textContent = "未收到操作结果，请检查网站或钥匙串后再重试。"; }
  }
  function render(item: Connection, environment: ExecutionTarget) {
    const row = document.createElement("article"); row.className = "connection-platform";
    const content = document.createElement("div");
    const title = document.createElement("h3"); title.textContent = environment === "cloud" ? "云电脑" : "本地电脑";
    const address = document.createElement("p"); address.textContent = item.url;
    const state = document.createElement("p"); state.className = "connection-state";
    state.textContent = item.enabled ? item.message : "Skill 已停用，不会参与后续自动匹配。";
    const note = document.createElement("p"); note.className = "connection-note";
    note.textContent = `${item.has_credentials ? "账号密码已存入钥匙串" : "手动 / 扫码登录"} · 别名：${item.aliases.join("、") || "无"}`;
    if (item.checked_at) note.textContent += ` · 上次检查 ${new Date(item.checked_at * 1000).toLocaleString()}`;
    const actions = document.createElement("div"); actions.className = "connection-actions";
    if (item.enabled) {
      actions.append(action("打开连接", () => void run(`使用 ${item.skill} Skill 打开${item.name}，调用 action=open，依据返回的页面证据判断登录，再用 action=report 回传客户端。不读取账号或业务内容，不做其他操作。`, environment)));
      actions.append(action("检查连接", () => void run(`使用 ${item.skill} Skill 调用 action=check，依据当前页面证据判断登录，再用 action=report 回传客户端。证据不足报 unknown，不重新打开或刷新页面，不读取账号或业务内容。`, environment)));
      if (item.has_credentials && item.browser_mode !== "current_chrome") actions.append(action("填入账号密码", () => {
        fillTarget = item; fillEnvironment = environment; pendingAction = "fill";
        el("custom-fill-title").textContent = "填入网站账号密码";
        el("custom-fill-yes").textContent = "确认填入";
        el("custom-fill-description").textContent = "凭据会交给此网站的登录表单；jerry助手 不会点击登录。请确认域名正确，并已停止 Agent 和手机接管。";
        el("custom-fill-target").textContent = `${item.name}：${new URL(item.url).origin}`; dialog.showModal();
      }));
    }
    if (item.has_credentials) actions.append(action("移除保存的凭据", () => {
      fillTarget = item; fillEnvironment = environment; pendingAction = "forget-credentials";
      el("custom-fill-title").textContent = "移除保存的凭据";
      el("custom-fill-yes").textContent = "确认移除";
      el("custom-fill-target").textContent = item.name;
      el("custom-fill-description").textContent = "仅从 Mac 钥匙串移除此连接保存的账号密码，移除后需重新提供。网站会话和 Skill 保留，不会删除网站账号。";
      dialog.showModal();
    }));
    const help = document.createElement("p"); help.className = "connection-note";
    help.textContent = `Skill：${item.skill} · 可在 Skills 页面停用 / 启用`;
    content.append(title, address, state, note, actions, help); row.append(content); return row;
  }
  el("custom-fill-no").onclick = () => { fillTarget = null; dialog.close(); };
  el("custom-fill-yes").onclick = () => {
    const target = fillTarget; fillTarget = null; dialog.close();
    if (target) { status.textContent = "正在处理；如有钥匙串提示请手动处理。"; void command(`/api/custom-connections/${target.id}/${pendingAction}`, fillEnvironment); }
  };
  async function refresh() {
    if (polling) return;
    polling = true;
    try {
      const targets: ExecutionTarget[] = ["local", "cloud"];
      const results = await Promise.allSettled(targets.map(target => invoke<{items: Connection[]}>("proxy_get", {path: targetPath("/api/custom-connections", target)})));
      const snapshots = results.map(result => result.status === "fulfilled" ? result.value.items : null);
      const next = JSON.stringify(snapshots);
      if (next !== last) {
        // IDs belong to each computer; pair by service name and address instead.
        // Keep duplicate entries visible, with at most one entry per target in a card.
        const groups: { key: string; example: Connection; entries: Partial<Record<ExecutionTarget, Connection>> }[] = [];
        snapshots.forEach((items, index) => {
          for (const item of items ?? []) {
            let address = item.url.trim();
            try { const url = new URL(address); url.hash = ""; address = url.href.replace(/\/$/, ""); } catch { /* Keep invalid legacy addresses visible. */ }
            const key = JSON.stringify([item.name.trim().toLowerCase(), address]);
            const target = targets[index];
            let group = groups.find(group => group.key === key && !group.entries[target]);
            if (!group) { group = { key, example: item, entries: {} }; groups.push(group); }
            group.entries[target] = item;
          }
        });
        const rows: HTMLElement[] = groups.map(group => {
          const card = document.createElement("article"); card.className = "connection-service-group";
          const title = document.createElement("h2"); title.textContent = group.example.name;
          const platforms = document.createElement("div"); platforms.className = "connection-platforms";
          targets.forEach((target, index) => {
            const item = group.entries[target];
            if (item) { platforms.append(render(item, target)); return; }
            const empty = document.createElement("div"); empty.className = "connection-platform";
            const heading = document.createElement("h3"); heading.textContent = target === "local" ? "本地电脑" : "云电脑";
            const message = document.createElement("p");
            message.textContent = snapshots[index] ? "尚未创建此连接，登录状态独立。" : "连接暂不可用，状态未确认。";
            empty.append(heading, message);
            if (snapshots[index]) {
              const actions = document.createElement("div"); actions.className = "connection-actions";
              actions.append(action("创建此连接", () => {
                form.reset(); destination.value = target; destinationChanged();
                el<HTMLInputElement>("custom-name").value = group.example.name;
                el<HTMLInputElement>("custom-url").value = group.example.url;
                el<HTMLInputElement>("custom-aliases").value = group.example.aliases.join(",");
                editorStatus.textContent = "请在这台电脑上单独登录，已有登录状态不会复制。";
                panel.showModal();
              }));
              empty.append(actions);
            }
            platforms.append(empty);
          });
          card.append(title, platforms); return card;
        });
        snapshots.forEach((items, index) => {
          if (!items) {
            const message = document.createElement("p"); message.className = "connection-note";
            message.textContent = `${targets[index] === "cloud" ? "云电脑" : "本地电脑"}的自定义连接暂不可用，状态未确认。`;
            rows.push(message);
          }
        });
        list.replaceChildren(...rows); last = next;
      }
    } finally { polling = false; }
  }
  function destinationChanged() {
    clearSecrets(); mode.value = 'manual';
    mode.querySelector<HTMLOptionElement>('option[value="password"]')!.disabled = creationTarget() === 'cloud';
    modeChanged();
  }
  destination.onchange = destinationChanged;
  destinationChanged();
  void refresh();
  const timer = setInterval(() => void refresh(), 3000);
  window.addEventListener("beforeunload", () => { clearSecrets(); clearInterval(timer); });
}
