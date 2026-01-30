/**
 * GeDrive Backup - 前端应用逻辑
 */

const { ipcRenderer } = require('electron');

// ========== 状态 ==========
let currentPage = 'dashboard';
let config = {};
let logs = [];
let editingSourceId = null;

// ========== 初始化 ==========
document.addEventListener('DOMContentLoaded', async () => {
    console.log('[App] 初始化...');

    // 绑定导航
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', () => {
            const page = item.dataset.page;
            switchPage(page);
        });
    });

    // 绑定按钮事件
    bindEvents();

    // 加载初始数据
    await loadConfig();
    await checkCloudConnection();
    await loadDashboard();

    // 监听事件
    setupEventListeners();

    console.log('[App] 初始化完成');
});

/**
 * 绑定按钮事件
 */
function bindEvents() {
    // 仪表板 - 立即备份
    document.getElementById('btnBackupNow').addEventListener('click', startBackup);

    // 仪表板 - 取消备份
    document.getElementById('btnCancelBackup').addEventListener('click', cancelBackup);

    // 备份源 - 添加
    document.getElementById('btnAddSource').addEventListener('click', () => {
        editingSourceId = null;
        prepareSourceModal({ title: '添加备份源', confirmText: '添加' });
        resetSourceForm();
        openModal('addSourceModal');
    });

    // 添加备份源 - 浏览文件夹
    document.getElementById('btnBrowseFolder').addEventListener('click', async () => {
        const folder = await ipcRenderer.invoke('dialog:selectFolder');
        if (folder) {
            document.getElementById('sourcePath').value = folder;
        }
    });

    // 添加备份源 - 确认
    document.getElementById('btnConfirmAddSource').addEventListener('click', addSource);

    // 云端 - 刷新
    document.getElementById('btnRefreshCloud').addEventListener('click', loadCloudFiles);

    // 日志 - 清空
    document.getElementById('btnClearLogs').addEventListener('click', () => {
        logs = [];
        renderLogs();
    });

    // 设置 - 密码显示/隐藏
    document.getElementById('btnTogglePassword').addEventListener('click', () => {
        const input = document.getElementById('encryptionPassword');
        input.type = input.type === 'password' ? 'text' : 'password';
    });

    // 设置 - 保存密码
    document.getElementById('btnSavePassword').addEventListener('click', savePassword);

    // 设置 - 保存云端设置
    document.getElementById('btnSaveCloud').addEventListener('click', saveCloudSettings);

    // 设置 - 保存本地设置
    document.getElementById('btnSaveLocal').addEventListener('click', saveLocalSettings);
}

/**
 * 设置事件监听器
 */
function setupEventListeners() {
    // 备份进度
    ipcRenderer.on('backup-progress', (event, progress) => {
        updateBackupProgress(progress);
    });

    // 备份日志
    ipcRenderer.on('backup-log', (event, log) => {
        addLog(log);
    });

    // 下载进度
    ipcRenderer.on('download-progress', (event, progress) => {
        console.log('[Download]', progress);
    });
}

// ========== 页面切换 ==========
function switchPage(page) {
    // 更新导航
    document.querySelectorAll('.nav-item').forEach(item => {
        item.classList.toggle('active', item.dataset.page === page);
    });

    // 更新页面
    document.querySelectorAll('.page').forEach(p => {
        p.classList.toggle('active', p.id === `page-${page}`);
    });

    currentPage = page;

    // 加载页面数据
    switch (page) {
        case 'dashboard':
            loadDashboard();
            break;
        case 'sources':
            loadSources();
            break;
        case 'cloud':
            loadCloudFiles();
            break;
        case 'logs':
            renderLogs();
            break;
        case 'settings':
            loadSettings();
            break;
    }
}

// ========== 配置 ==========
async function loadConfig() {
    config = await ipcRenderer.invoke('config:get');
    console.log('[App] 配置已加载', config);
}

// ========== 仪表板 ==========
async function loadDashboard() {
    // 加载备份状态
    const status = await ipcRenderer.invoke('backup:status');
    updateBackupStatus(status);

    // 加载云盘容量
    loadQuota();

    // 加载备份源概览
    const sources = await ipcRenderer.invoke('sources:list');
    renderSourcesOverview(sources);

    // 加载备份历史
    const history = await ipcRenderer.invoke('backup:history', 5);
    renderRecentHistory(history);
}

/**
 * 更新备份状态
 */
function updateBackupStatus(status) {
    const indicator = document.getElementById('backupStatusIndicator');
    const icon = indicator.querySelector('.status-icon');
    const label = indicator.querySelector('.status-label');
    const detail = document.getElementById('lastBackupTime');

    if (status.isRunning) {
        icon.className = 'status-icon running';
        icon.textContent = '⟳';
        label.textContent = '备份中...';
    } else {
        icon.className = 'status-icon idle';
        icon.textContent = '✓';
        label.textContent = '就绪';
    }

    if (status.lastBackup) {
        const time = new Date(status.lastBackup.endTime);
        detail.textContent = `上次备份: ${formatTime(time)}`;
    }
}

/**
 * 更新备份进度
 */
function updateBackupProgress(progress) {
    const container = document.getElementById('backupProgress');
    const fill = container.querySelector('.progress-fill');
    const stage = document.getElementById('progressStage');
    const percent = document.getElementById('progressPercent');
    const uploadContainer = document.getElementById('uploadProgress');
    const uploadFill = document.getElementById('uploadProgressFill');
    const uploadText = document.getElementById('uploadProgressText');
    const uploadEta = document.getElementById('uploadEta');

    const stageNames = {
        'scanning': '扫描文件...',
        'compressing': '压缩打包...',
        'uploading': '上传中...',
        'cleanup': '清理中...',
        'done': '完成'
    };

    if (progress.stage === 'done') {
        container.classList.add('hidden');
        uploadContainer.classList.add('hidden');
        loadDashboard();
    } else {
        container.classList.remove('hidden');
        fill.style.width = `${progress.percent}%`;
        stage.textContent = stageNames[progress.stage] || progress.stage;
        percent.textContent = `${progress.percent}%`;
    }

    if (progress.stage === 'uploading' && progress.upload) {
        uploadContainer.classList.remove('hidden');
        const uploadPercent = typeof progress.upload.percent === 'number' ? progress.upload.percent : 0;
        uploadFill.style.width = `${uploadPercent}%`;

        const transferred = progress.upload.transferred || '--';
        const total = progress.upload.total || null;
        const speed = progress.upload.speed || null;
        const left = progress.upload.eta || null;

        uploadText.textContent = `上传进度: ${uploadPercent}% · ${transferred}${total ? ` / ${total}` : ''}${speed ? ` · ${speed}` : ''}`;
        uploadEta.textContent = left ? `预计剩余: ${left}` : '--';
    } else {
        uploadContainer.classList.add('hidden');
    }

    // 更新状态图标
    const indicator = document.getElementById('backupStatusIndicator');
    const icon = indicator.querySelector('.status-icon');
    const label = indicator.querySelector('.status-label');

    if (progress.stage !== 'done') {
        icon.className = 'status-icon running';
        icon.textContent = '⟳';
        label.textContent = '备份中...';
    } else {
        icon.className = 'status-icon idle';
        icon.textContent = '✓';
        label.textContent = '就绪';
    }
}

/**
 * 加载云盘容量
 */
async function loadQuota() {
    const quota = await ipcRenderer.invoke('cloud:getQuota');

    if (quota.error) {
        document.getElementById('quotaPercent').textContent = 'N/A';
        return;
    }

    const circle = document.getElementById('quotaCircle');
    circle.setAttribute('stroke-dasharray', `${quota.usedPercent}, 100`);

    document.getElementById('quotaPercent').textContent = `${quota.usedPercent}%`;
    document.getElementById('quotaUsed').textContent = quota.usedFormatted;
    document.getElementById('quotaTotal').textContent = quota.totalFormatted;
}

/**
 * 渲染备份源概览
 */
function renderSourcesOverview(sources) {
    const container = document.getElementById('sourcesOverview');

    if (!sources || sources.length === 0) {
        container.innerHTML = '<div class="empty">暂无备份源</div>';
        return;
    }

    container.innerHTML = sources.map(s => `
        <div class="source-item">
            <div class="source-info">
                <div class="source-icon">📁</div>
                <div>
                    <div class="source-name">${escapeHtml(s.name)}</div>
                    <div class="source-path">${escapeHtml(s.path)}</div>
                </div>
            </div>
            <span style="color: ${s.enabled ? 'var(--success)' : 'var(--text-muted)'}">
                ${s.enabled ? '●' : '○'}
            </span>
        </div>
    `).join('');
}

/**
 * 渲染最近备份历史
 */
function renderRecentHistory(history) {
    const container = document.getElementById('recentHistory');

    if (!history || history.length === 0) {
        container.innerHTML = '<li class="empty">暂无备份记录</li>';
        return;
    }

    container.innerHTML = history.map(h => `
        <li class="history-item">
            <div style="display: flex; align-items: center;">
                <span class="history-status ${h.success ? 'success' : 'error'}"></span>
                <span>${h.success ? '备份成功' : '备份失败'}</span>
                ${h.changedCount > 0 ? `<span style="margin-left: 8px; color: var(--text-muted);">(${h.changedCount} 个文件)</span>` : ''}
            </div>
            <span class="history-time">${formatTime(new Date(h.endTime))}</span>
        </li>
    `).join('');
}

// ========== 备份操作 ==========
let isBackingUp = false;

async function startBackup() {
    isBackingUp = true;
    const btnStart = document.getElementById('btnBackupNow');
    const btnCancel = document.getElementById('btnCancelBackup');

    btnStart.classList.add('hidden');
    btnCancel.classList.remove('hidden');

    try {
        const result = await ipcRenderer.invoke('backup:start');

        if (result.cancelled) {
            showToast('备份已取消', 'info');
        } else if (result.success) {
            showToast('备份完成！', 'success');
        } else if (result.error) {
            showToast(`备份失败: ${result.error}`, 'error');
        }
    } catch (error) {
        showToast(`错误: ${error.message}`, 'error');
    } finally {
        isBackingUp = false;
        btnStart.classList.remove('hidden');
        btnCancel.classList.add('hidden');
        loadDashboard();
    }
}

async function cancelBackup() {
    if (!isBackingUp) return;

    const result = await ipcRenderer.invoke('backup:cancel');
    if (result.success) {
        showToast('正在取消备份...', 'info');
    }
}

// ========== 备份源管理 ==========
async function loadSources() {
    const sources = await ipcRenderer.invoke('sources:list');
    const container = document.getElementById('sourcesList');

    if (!sources || sources.length === 0) {
        container.innerHTML = '<div class="empty">暂无备份源，点击右上角添加</div>';
        return;
    }

    const scheduleNames = {
        'hourly': '每小时',
        'daily': '每天',
        'weekly': '每周',
        'monthly': '每月'
    };

    container.innerHTML = sources.map(s => `
        <div class="source-card">
            <div class="source-card-header">
                <div class="source-card-title">
                    <span style="font-size: 24px;">📁</span>
                    <h4>${escapeHtml(s.name)}</h4>
                </div>
                <label class="source-toggle">
                    <input type="checkbox" ${s.enabled ? 'checked' : ''} 
                           onchange="toggleSource('${s.id}')">
                    <span class="slider"></span>
                </label>
            </div>
            <div class="source-card-path">${escapeHtml(s.path)}</div>
            <div class="source-card-schedule">
                <span>⏰</span>
                <span>${scheduleNames[s.schedule] || s.schedule} ${s.time}</span>
            </div>
            <div class="source-card-actions">
                <button class="btn btn-sm btn-secondary" onclick="backupSource('${s.id}')">
                    备份
                </button>
                <button class="btn btn-sm btn-secondary" onclick="editSource('${s.id}')">
                    编辑
                </button>
                <button class="btn btn-sm btn-danger" onclick="deleteSource('${s.id}')">
                    删除
                </button>
            </div>
        </div>
    `).join('');
}

/**
 * 添加备份源
 */
async function addSource() {
    const name = document.getElementById('sourceName').value.trim();
    const path = document.getElementById('sourcePath').value.trim();
    const schedule = document.getElementById('sourceSchedule').value;
    const time = document.getElementById('sourceTime').value;
    const ignorePatternsRaw = document.getElementById('sourceIgnorePatterns').value;

    if (!name || !path) {
        showToast('请填写名称和路径', 'error');
        return;
    }

    const ignore = {
        patterns: (ignorePatternsRaw || '').split(/\r?\n/)
    };

    const result = editingSourceId
        ? await ipcRenderer.invoke('sources:update', editingSourceId, { name, path, schedule, time, ignore })
        : await ipcRenderer.invoke('sources:add', { name, path, schedule, time, ignore });

    if (result.success) {
        showToast(editingSourceId ? '备份源已更新' : '备份源已添加', 'success');
        closeModal('addSourceModal');
        editingSourceId = null;
        resetSourceForm();

        // 刷新列表
        if (currentPage === 'sources') {
            loadSources();
        }
        loadDashboard();
    } else {
        showToast(result.error, 'error');
    }
}

/**
 * 切换备份源状态
 */
async function toggleSource(id) {
    const result = await ipcRenderer.invoke('sources:toggle', id);
    if (!result.success) {
        showToast(result.error, 'error');
        loadSources();
    }
}

/**
 * 删除备份源
 */
async function deleteSource(id) {
    if (!confirm('确定要删除此备份源吗？')) {
        return;
    }

    const result = await ipcRenderer.invoke('sources:delete', id);

    if (result.success) {
        showToast('已删除', 'success');
        loadSources();
        loadDashboard();
    } else {
        showToast(result.error, 'error');
    }
}

/**
 * 备份单个源
 */
async function backupSource(id) {
    showToast('开始备份...', 'info');
    const result = await ipcRenderer.invoke('backup:start', id);

    if (result.success) {
        showToast('备份完成！', 'success');
    } else if (result.error) {
        showToast(`备份失败: ${result.error}`, 'error');
    }
}

async function editSource(id) {
    const sources = await ipcRenderer.invoke('sources:list');
    const source = (sources || []).find(s => s.id === id);
    if (!source) {
        showToast('未找到备份源', 'error');
        return;
    }

    editingSourceId = id;
    prepareSourceModal({ title: '编辑备份源', confirmText: '保存' });
    document.getElementById('sourceName').value = source.name || '';
    document.getElementById('sourcePath').value = source.path || '';
    document.getElementById('sourceSchedule').value = source.schedule || 'daily';
    document.getElementById('sourceTime').value = source.time || '22:00';
    const patterns = (source.ignore && Array.isArray(source.ignore.patterns) && source.ignore.patterns.length > 0)
        ? source.ignore.patterns
        : [
            ...(((source.ignore && source.ignore.dirs) || []).map(d => `${d}/`)),
            ...(((source.ignore && source.ignore.exts) || []).map(e => `*${e}`))
        ];
    document.getElementById('sourceIgnorePatterns').value = (patterns || []).join('\n');
    openModal('addSourceModal');
}

// ========== 云端管理 ==========
async function checkCloudConnection() {
    const statusEl = document.getElementById('cloudStatus');
    const dot = statusEl.querySelector('.status-dot');
    const text = statusEl.querySelector('span:last-child');

    const result = await ipcRenderer.invoke('cloud:checkConnection');

    if (result.success) {
        dot.className = 'status-dot connected';
        text.textContent = '已连接';
    } else {
        dot.className = 'status-dot error';
        text.textContent = result.error || '连接失败';
    }
}

async function loadCloudFiles() {
    const container = document.getElementById('cloudFilesList');
    container.innerHTML = '<tr><td colspan="4" class="loading">加载中...</td></tr>';

    const files = await ipcRenderer.invoke('cloud:listFiles');

    if (files.error) {
        container.innerHTML = `<tr><td colspan="4" class="empty">${files.error}</td></tr>`;
        return;
    }

    if (!files || files.length === 0) {
        container.innerHTML = '<tr><td colspan="4" class="empty">暂无备份文件</td></tr>';
        return;
    }

    container.innerHTML = files.map(f => `
        <tr>
            <td>📦 ${escapeHtml(f.name)}</td>
            <td>${f.sizeFormatted}</td>
            <td>${formatTime(new Date(f.modTime))}</td>
            <td>
                <button class="btn btn-sm btn-secondary" onclick="downloadFile('${escapeHtml(f.name)}')">
                    下载
                </button>
                <button class="btn btn-sm btn-danger" onclick="deleteCloudFile('${escapeHtml(f.name)}')">
                    删除
                </button>
            </td>
        </tr>
    `).join('');
}

async function downloadFile(name) {
    showToast('开始下载...', 'info');
    const result = await ipcRenderer.invoke('cloud:download', name);

    if (result.canceled) {
        return;
    }

    if (result.success) {
        showToast('下载完成', 'success');
    } else {
        showToast(`下载失败: ${result.error}`, 'error');
    }
}

async function deleteCloudFile(name) {
    if (!confirm(`确定要删除云端文件 "${name}" 吗？`)) {
        return;
    }

    const result = await ipcRenderer.invoke('cloud:delete', name);

    if (result.success) {
        showToast('已删除', 'success');
        loadCloudFiles();
    } else {
        showToast(result.error, 'error');
    }
}

// ========== 日志 ==========
function addLog(log) {
    logs.push(log);

    // 限制日志数量
    if (logs.length > 500) {
        logs = logs.slice(-500);
    }

    if (currentPage === 'logs') {
        renderLogs();
    }
}

function renderLogs() {
    const container = document.getElementById('logsContent');

    if (logs.length === 0) {
        container.innerHTML = '<div class="log-item info">暂无日志</div>';
        return;
    }

    container.innerHTML = logs.map(log => `
        <div class="log-item ${log.level}">
            <span style="color: var(--text-muted)">[${formatTime(new Date(log.timestamp))}]</span>
            ${escapeHtml(log.message)}
        </div>
    `).join('');

    // 滚动到底部
    container.scrollTop = container.scrollHeight;
}

// ========== 设置 ==========
async function loadSettings() {
    await loadConfig();

    document.getElementById('remoteName').value = config.cloud?.remoteName || 'gdrive';
    document.getElementById('remotePath').value = config.cloud?.remotePath || 'backups/gege_drive';
    document.getElementById('retentionDays').value = config.localRetentionDays || 7;
}

async function savePassword() {
    const password = document.getElementById('encryptionPassword').value;

    if (!password) {
        showToast('请输入密码', 'error');
        return;
    }

    await ipcRenderer.invoke('config:setPassword', password);
    showToast('密码已保存', 'success');
    document.getElementById('encryptionPassword').value = '';
}

async function saveCloudSettings() {
    const remoteName = document.getElementById('remoteName').value.trim();
    const remotePath = document.getElementById('remotePath').value.trim();

    if (!remoteName) {
        showToast('请填写远程名称', 'error');
        return;
    }

    await ipcRenderer.invoke('config:update', {
        cloud: { remoteName, remotePath }
    });

    showToast('云端设置已保存', 'success');
    checkCloudConnection();
}

async function saveLocalSettings() {
    const retentionDays = parseInt(document.getElementById('retentionDays').value) || 7;

    await ipcRenderer.invoke('config:update', {
        localRetentionDays: retentionDays
    });

    showToast('本地设置已保存', 'success');
}

// ========== 模态框 ==========
function openModal(id) {
    document.getElementById(id).classList.add('active');
}

function closeModal(id) {
    document.getElementById(id).classList.remove('active');
    if (id === 'addSourceModal') {
        editingSourceId = null;
        prepareSourceModal({ title: '添加备份源', confirmText: '添加' });
        resetSourceForm();
    }
}

function resetSourceForm() {
    document.getElementById('sourceName').value = '';
    document.getElementById('sourcePath').value = '';
    document.getElementById('sourceSchedule').value = 'daily';
    document.getElementById('sourceTime').value = '22:00';
    document.getElementById('sourceIgnorePatterns').value = '';
}

function prepareSourceModal({ title, confirmText }) {
    const titleEl = document.querySelector('#addSourceModal .modal-header h3');
    const confirmBtn = document.getElementById('btnConfirmAddSource');
    if (titleEl) titleEl.textContent = title;
    if (confirmBtn) confirmBtn.textContent = confirmText;
}

// ========== Toast 通知 ==========
function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;

    container.appendChild(toast);

    setTimeout(() => {
        toast.remove();
    }, 3000);
}

// ========== 工具函数 ==========
function escapeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatTime(date) {
    if (!date || isNaN(date.getTime())) return '--';

    const now = new Date();
    const diff = now - date;

    if (diff < 60000) {
        return '刚刚';
    } else if (diff < 3600000) {
        return `${Math.floor(diff / 60000)} 分钟前`;
    } else if (diff < 86400000) {
        return `${Math.floor(diff / 3600000)} 小时前`;
    } else {
        return date.toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    }
}

// 暴露给全局
window.switchPage = switchPage;
window.toggleSource = toggleSource;
window.deleteSource = deleteSource;
window.backupSource = backupSource;
window.downloadFile = downloadFile;
window.deleteCloudFile = deleteCloudFile;
window.openModal = openModal;
window.closeModal = closeModal;
