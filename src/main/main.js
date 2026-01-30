/**
 * Electron 主进程入口
 */

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');

const ConfigManager = require('./configManager');
const BackupEngine = require('./backupEngine');
const RcloneWrapper = require('./rcloneWrapper');
const Scheduler = require('./scheduler');

// 基础路径（应用根目录）
// 基础路径（应用根目录）
// 强制使用固定的项目根目录，确保打包后能读取到原有的 data 和 bin
const BASE_PATH = 'd:\\backup\\gege_drive';

// 全局实例
let mainWindow = null;
let configManager = null;
let backupEngine = null;
let rclone = null;
let scheduler = null;

/**
 * 创建主窗口
 */
function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: 900,
        minHeight: 600,
        icon: path.join(BASE_PATH, 'assets', 'icon.png'),
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        },
        show: false,
        backgroundColor: '#1a1a2e'
    });

    mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

    // 准备好后显示
    mainWindow.once('ready-to-show', () => {
        mainWindow.show();
    });

    // 开发模式打开 DevTools
    if (process.argv.includes('--dev')) {
        mainWindow.webContents.openDevTools();
    }

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

/**
 * 初始化应用
 */
function initApp() {
    console.log('[Main] 正在初始化...');
    console.log('[Main] 基础路径:', BASE_PATH);

    // 初始化配置管理器
    configManager = new ConfigManager(BASE_PATH);
    configManager.init();

    // 初始化 rclone
    rclone = new RcloneWrapper(BASE_PATH);
    const config = configManager.getConfig();
    if (config.cloud) {
        rclone.setRemote(config.cloud.remoteName, config.cloud.remotePath);
    }

    // 初始化备份引擎
    backupEngine = new BackupEngine(BASE_PATH, configManager);
    backupEngine.init();

    // 设置进度和日志回调
    backupEngine.onProgress = (progress) => {
        if (mainWindow) {
            mainWindow.webContents.send('backup-progress', progress);
        }
    };

    backupEngine.onLog = (log) => {
        if (mainWindow) {
            mainWindow.webContents.send('backup-log', log);
        }
    };

    // 初始化调度器
    scheduler = new Scheduler(backupEngine, configManager);
    scheduler.init();

    console.log('[Main] 初始化完成');
}

// ========== IPC 处理器 ==========

// 配置相关
ipcMain.handle('config:get', () => {
    return configManager.getConfig();
});

ipcMain.handle('config:update', (event, updates) => {
    return configManager.updateConfig(updates);
});

ipcMain.handle('config:setPassword', (event, password) => {
    configManager.setEncryptionPassword(password);
    return { success: true };
});

// 备份源相关
ipcMain.handle('sources:list', () => {
    return configManager.getSources();
});

ipcMain.handle('sources:add', async (event, source) => {
    try {
        const result = configManager.addSource(source);
        scheduler.refreshJobs();
        return { success: true, source: result };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sources:update', (event, id, updates) => {
    try {
        const result = configManager.updateSource(id, updates);
        scheduler.refreshJobs();
        return { success: true, source: result };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sources:delete', (event, id) => {
    try {
        configManager.deleteSource(id);
        scheduler.refreshJobs();
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sources:toggle', (event, id) => {
    try {
        const result = configManager.toggleSource(id);
        scheduler.refreshJobs();
        return { success: true, source: result };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// 选择目录对话框
ipcMain.handle('dialog:selectFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory']
    });
    if (result.canceled) {
        return null;
    }
    return result.filePaths[0];
});

// 备份相关
ipcMain.handle('backup:start', async (event, sourceId) => {
    try {
        const result = await backupEngine.runBackup(sourceId);
        return result;
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('backup:status', () => {
    return backupEngine.getStatus();
});

ipcMain.handle('backup:history', (event, limit) => {
    return backupEngine.getHistory(limit);
});

ipcMain.handle('backup:cancel', () => {
    if (backupEngine.isRunning) {
        backupEngine.cancel();
        rclone.cancelUpload();
        return { success: true };
    }
    return { success: false, error: '没有正在运行的备份任务' };
});

// 云端相关
ipcMain.handle('cloud:checkConnection', async () => {
    return await rclone.checkConnection();
});

ipcMain.handle('cloud:getQuota', async () => {
    try {
        return await rclone.getQuota();
    } catch (error) {
        return { error: error.message };
    }
});

ipcMain.handle('cloud:listFiles', async (event, remotePath) => {
    try {
        return await rclone.listFiles(remotePath);
    } catch (error) {
        return { error: error.message };
    }
});

ipcMain.handle('cloud:download', async (event, remotePath, localPath) => {
    try {
        // 如果没有指定本地路径，让用户选择
        if (!localPath) {
            const result = await dialog.showSaveDialog(mainWindow, {
                defaultPath: path.basename(remotePath)
            });
            if (result.canceled) {
                return { canceled: true };
            }
            localPath = result.filePath;
        }

        await rclone.download(remotePath, localPath, (progress) => {
            mainWindow.webContents.send('download-progress', progress);
        });

        return { success: true, localPath };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('cloud:delete', async (event, remotePath) => {
    try {
        await rclone.deleteFile(remotePath);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// 调度器相关
ipcMain.handle('scheduler:status', () => {
    return scheduler.getStatus();
});

ipcMain.handle('scheduler:refresh', () => {
    scheduler.refreshJobs();
    return scheduler.getStatus();
});

// 系统相关
ipcMain.handle('system:openFolder', (event, folderPath) => {
    shell.openPath(folderPath);
});

ipcMain.handle('system:getBasePath', () => {
    return BASE_PATH;
});

// ========== 应用生命周期 ==========

app.whenReady().then(() => {
    initApp();
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        if (scheduler) {
            scheduler.destroy();
        }
        app.quit();
    }
});

app.on('before-quit', () => {
    if (scheduler) {
        scheduler.destroy();
    }
});
