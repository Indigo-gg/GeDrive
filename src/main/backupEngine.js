/**
 * 备份引擎
 * 核心备份逻辑：文件扫描、增量检测、压缩加密、上传
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const RcloneWrapper = require('./rcloneWrapper');

class BackupEngine {
    constructor(basePath, configManager) {
        this.basePath = basePath;
        this.configManager = configManager;
        this.rclone = new RcloneWrapper(basePath);

        this.manifestPath = path.join(basePath, 'data', 'manifest.json');
        this.historyPath = path.join(basePath, 'data', 'history.json');
        this.archiveDir = path.join(basePath, 'archive');
        this.logsDir = path.join(basePath, 'logs');
        this.sevenZipPath = path.join(basePath, 'bin', '7za.exe');

        this.manifest = { files: {} };
        this.history = [];
        this.isRunning = false;
        this.cancelled = false;
        this.currentTask = null;

        // 事件回调
        this.onProgress = null;
        this.onLog = null;
    }

    /**
     * 取消当前备份
     */
    cancel() {
        if (this.isRunning) {
            this.cancelled = true;
            this.log('备份已取消', 'warning');
        }
    }

    /**
     * 初始化备份引擎
     */
    init() {
        // 确保目录存在
        [this.archiveDir, this.logsDir, path.dirname(this.manifestPath)].forEach(dir => {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        });

        // 加载 manifest
        this.loadManifest();
        this.loadHistory();

        // 配置 rclone
        const config = this.configManager.getConfig();
        if (config.cloud) {
            this.rclone.setRemote(config.cloud.remoteName, config.cloud.remotePath);
        }

        // 清理残留的临时目录
        this.cleanupLeftoverTemp();

        this.log('备份引擎已初始化');
        return true;
    }

    /**
     * 清理残留的临时目录
     */
    cleanupLeftoverTemp() {
        const tempBase = path.join(this.basePath, 'temp');
        if (!fs.existsSync(tempBase)) return;

        try {
            const dirs = fs.readdirSync(tempBase);
            for (const dir of dirs) {
                if (dir.startsWith('backup_')) {
                    const fullPath = path.join(tempBase, dir);
                    try {
                        fs.rmSync(fullPath, { recursive: true, force: true });
                        console.log('[BackupEngine] 已清理残留临时目录:', dir);
                    } catch (e) {
                        // 忽略
                    }
                }
            }
        } catch (error) {
            // 忽略错误
        }
    }

    /**
     * 加载 manifest
     */
    loadManifest() {
        try {
            if (fs.existsSync(this.manifestPath)) {
                const data = fs.readFileSync(this.manifestPath, 'utf-8');
                this.manifest = JSON.parse(data);
            }
        } catch (error) {
            this.log(`加载 manifest 失败: ${error.message}`, 'error');
            this.manifest = { files: {} };
        }
    }

    /**
     * 保存 manifest
     */
    saveManifest() {
        try {
            fs.writeFileSync(this.manifestPath, JSON.stringify(this.manifest, null, 2), 'utf-8');
        } catch (error) {
            this.log(`保存 manifest 失败: ${error.message}`, 'error');
        }
    }

    /**
     * 加载备份历史
     */
    loadHistory() {
        try {
            if (fs.existsSync(this.historyPath)) {
                const data = fs.readFileSync(this.historyPath, 'utf-8');
                this.history = JSON.parse(data);
            }
        } catch (error) {
            this.history = [];
        }
    }

    /**
     * 保存备份历史
     */
    saveHistory() {
        try {
            // 只保留最近 100 条记录
            if (this.history.length > 100) {
                this.history = this.history.slice(-100);
            }
            fs.writeFileSync(this.historyPath, JSON.stringify(this.history, null, 2), 'utf-8');
        } catch (error) {
            this.log(`保存历史失败: ${error.message}`, 'error');
        }
    }

    /**
     * 计算文件 MD5
     */
    calculateMD5(filePath) {
        return new Promise((resolve, reject) => {
            const hash = crypto.createHash('md5');
            const stream = fs.createReadStream(filePath);

            stream.on('data', data => hash.update(data));
            stream.on('end', () => resolve(hash.digest('hex')));
            stream.on('error', reject);
        });
    }

    /**
     * 需要忽略的文件和目录
     */
    createIgnoreMatcher(ignore) {
        const basePatterns = [
            'node_modules/',
            '.git/',
            '.svn/',
            '__pycache__/',
            '.cache/',
            'temp/',
            'tmp/',
            '.gitignore',
            '*.asar',
            '*.tmp',
            '*.temp',
            '*.lock',
            '*.log'
        ];

        const legacyDirs = ignore && Array.isArray(ignore.dirs) ? ignore.dirs : [];
        const legacyExts = ignore && Array.isArray(ignore.exts) ? ignore.exts : [];
        const legacyPatterns = [
            ...legacyDirs.map(d => `${String(d).trim()}/`).filter(p => p !== '/'),
            ...legacyExts.map(e => `*${String(e).trim()}`).filter(Boolean)
        ];

        const patterns = ignore && Array.isArray(ignore.patterns) ? ignore.patterns : [];
        const baseRuleLines = [...basePatterns, ...legacyPatterns, ...patterns];

        const baseRules = this.compileIgnoreRules(baseRuleLines, '');
        return this.createIgnoreMatcherFromRules(baseRules);
    }

    createIgnoreMatcherFromRules(rules) {
        return (relPath) => {
            const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!normalized) return false;

            const basename = normalized.includes('/') ? normalized.split('/').pop() : normalized;
            let ignored = false;

            for (const rule of rules) {
                const candidate = rule.target === 'basename' ? basename : normalized;
                if (rule.regex.test(candidate)) {
                    ignored = !rule.negate;
                }
            }

            return ignored;
        };
    }

    compileIgnoreRules(patternLines, scopePrefix) {
        const prefix = String(scopePrefix || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');

        return (patternLines || [])
            .map(p => String(p))
            .flatMap(text => text.split(/\r?\n/))
            .map(line => line.trim())
            .filter(line => line.length > 0)
            .filter(line => !line.startsWith('#'))
            .map(line => this.toScopedPatternLine(line, prefix))
            .map(line => {
                const negate = line.startsWith('!');
                let pattern = negate ? line.slice(1).trim() : line;

                const anchored = pattern.startsWith('/');
                if (anchored) pattern = pattern.slice(1);

                const dirOnly = pattern.endsWith('/');
                if (dirOnly) pattern = pattern.slice(0, -1);

                const hasSlash = pattern.includes('/');

                const glob = this.globToRegExpSource(pattern);
                let source;
                let target;

                if (!hasSlash) {
                    if (anchored) {
                        source = dirOnly ? `^${glob}(/.*)?$` : `^${glob}$`;
                        target = 'path';
                    } else if (dirOnly) {
                        source = `(^|.*/)${glob}(/.*)?$`;
                        target = 'path';
                    } else {
                        source = `^${glob}$`;
                        target = 'basename';
                    }
                } else {
                    if (anchored) {
                        source = dirOnly ? `^${glob}(/.*)?$` : `^${glob}$`;
                    } else {
                        source = dirOnly ? `(^|.*/)${glob}(/.*)?$` : `(^|.*/)${glob}$`;
                    }
                    target = 'path';
                }

                return {
                    negate,
                    target,
                    regex: new RegExp(source, 'i')
                };
            });
    }

    toScopedPatternLine(line, prefix) {
        const raw = String(line || '').trim();
        if (!raw) return raw;

        const negate = raw.startsWith('!');
        const body = negate ? raw.slice(1).trim() : raw;

        if (!prefix) return raw;

        const dirOnly = body.endsWith('/');
        const anchoredToFile = body.startsWith('/');
        const pattern = anchoredToFile ? body.slice(1) : body;

        const hasSlash = pattern.includes('/');

        if (hasSlash) {
            const scoped = `/${prefix}/${pattern}${dirOnly ? '/' : ''}`;
            return negate ? `!${scoped}` : scoped;
        }

        const scoped = anchoredToFile
            ? `/${prefix}/${pattern}${dirOnly ? '/' : ''}`
            : `/${prefix}/**/${pattern}${dirOnly ? '/' : ''}`;
        return negate ? `!${scoped}` : scoped;
    }

    globToRegExpSource(pattern) {
        const text = String(pattern || '');
        let out = '';

        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (ch === '*') {
                const next = text[i + 1];
                if (next === '*') {
                    while (text[i + 1] === '*') i++;
                    out += '.*';
                } else {
                    out += '[^/]*';
                }
                continue;
            }
            if (ch === '?') {
                out += '[^/]';
                continue;
            }
            if ('\\^$+?.()|{}[]'.includes(ch)) {
                out += `\\${ch}`;
                continue;
            }
            out += ch;
        }

        return out;
    }

    /**
     * 扫描目录变化
     */
    async scanChanges(sourcePath, sourceId, ignore) {
        this.log(`正在扫描: ${sourcePath}`);

        const changedFiles = [];
        const currentFiles = {};
        const deletedFiles = [];
        let skippedCount = 0;
        const baseRules = this.compileIgnoreRules(
            [
                'node_modules/',
                '.git/',
                '.svn/',
                '__pycache__/',
                '.cache/',
                'temp/',
                'tmp/',
                '.gitignore',
                '*.asar',
                '*.tmp',
                '*.temp',
                '*.lock',
                '*.log',
                ...((ignore && Array.isArray(ignore.dirs) ? ignore.dirs : []).map(d => `${d}/`)),
                ...((ignore && Array.isArray(ignore.exts) ? ignore.exts : []).map(e => `*${e}`)),
                ...((ignore && Array.isArray(ignore.patterns) ? ignore.patterns : []))
            ],
            ''
        );

        // 递归扫描文件
        const scanDir = async (dir, inheritedRules) => {
            let entries;
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch (error) {
                this.log(`无法读取目录: ${dir} - ${error.message}`, 'warning');
                return;
            }

            let rules = inheritedRules;
            const ignoreFilePath = path.join(dir, '.gitignore');
            if (fs.existsSync(ignoreFilePath)) {
                try {
                    const content = fs.readFileSync(ignoreFilePath, 'utf-8');
                    const dirRel = path.relative(sourcePath, dir).replace(/\\/g, '/');
                    const prefix = dirRel === '.' ? '' : dirRel;
                    const localRules = this.compileIgnoreRules(content.split(/\r?\n/), prefix);
                    rules = rules.concat(localRules);
                } catch {
                    rules = inheritedRules;
                }
            }

            const isIgnored = this.createIgnoreMatcherFromRules(rules);

            for (const entry of entries) {
                const fullPath = path.join(dir, entry.name);
                const relPath = path.relative(sourcePath, fullPath).replace(/\\/g, '/');
                const manifestKey = `${sourceId}:${relPath}`;

                if (isIgnored(relPath)) {
                    skippedCount++;
                    continue;
                }

                if (entry.isDirectory()) {
                    await scanDir(fullPath, rules);
                } else if (entry.isFile()) {
                    currentFiles[manifestKey] = true;

                    try {
                        const stats = fs.statSync(fullPath);

                        // 跳过太大的文件（超过 500MB）
                        if (stats.size > 500 * 1024 * 1024) {
                            this.log(`跳过大文件: ${relPath} (${this.formatBytes(stats.size)})`, 'warning');
                            skippedCount++;
                            continue;
                        }

                        const hash = await this.calculateMD5(fullPath);

                        // 检查是否有变化
                        const existing = this.manifest.files[manifestKey];
                        if (!existing || existing.hash !== hash) {
                            changedFiles.push({
                                fullPath,
                                relPath,
                                hash,
                                size: stats.size,
                                mtime: stats.mtime.toISOString()
                            });
                        }
                    } catch (error) {
                        // 静默跳过无法读取的文件
                        skippedCount++;
                    }
                }
            }
        };

        await scanDir(sourcePath, baseRules);

        if (skippedCount > 0) {
            this.log(`已跳过 ${skippedCount} 个不支持的文件/目录`);
        }

        // 检测删除的文件
        const prefix = `${sourceId}:`;
        Object.keys(this.manifest.files).forEach(key => {
            if (key.startsWith(prefix) && !currentFiles[key]) {
                deletedFiles.push(key);
            }
        });

        return { changedFiles, deletedFiles, currentFiles };
    }

    /**
     * 执行备份任务
     */
    async runBackup(sourceId = null) {
        if (this.isRunning) {
            throw new Error('已有备份任务正在运行');
        }

        this.isRunning = true;
        const startTime = Date.now();
        const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

        const result = {
            success: false,
            sourceId,
            startTime: new Date().toISOString(),
            endTime: null,
            changedCount: 0,
            deletedCount: 0,
            archiveName: null,
            archiveSize: 0,
            uploaded: false,
            error: null
        };

        try {
            const config = this.configManager.getConfig();
            const sources = sourceId
                ? config.backupSources.filter(s => s.id === sourceId && s.enabled)
                : config.backupSources.filter(s => s.enabled);

            if (sources.length === 0) {
                throw new Error('没有可用的备份源');
            }

            this.log(`开始备份任务，共 ${sources.length} 个备份源`);
            this.updateProgress({ stage: 'scanning', percent: 0 });

            // 扫描所有源
            let allChangedFiles = [];
            let allDeletedFiles = [];

            for (let i = 0; i < sources.length; i++) {
                const source = sources[i];
                this.log(`正在扫描: ${source.name}`);

                const { changedFiles, deletedFiles } = await this.scanChanges(source.path, source.id, source.ignore);

                allChangedFiles = allChangedFiles.concat(
                    changedFiles.map(f => ({ ...f, sourceId: source.id, sourceName: source.name }))
                );
                allDeletedFiles = allDeletedFiles.concat(deletedFiles);

                this.updateProgress({
                    stage: 'scanning',
                    percent: Math.round(((i + 1) / sources.length) * 30)
                });
            }

            result.changedCount = allChangedFiles.length;
            result.deletedCount = allDeletedFiles.length;

            this.log(`扫描完成: ${allChangedFiles.length} 个文件变化, ${allDeletedFiles.length} 个文件删除`);

            // 处理删除的文件
            allDeletedFiles.forEach(key => {
                delete this.manifest.files[key];
                this.log(`记录删除: ${key}`);
            });

            // 如果没有变化
            if (allChangedFiles.length === 0 && allDeletedFiles.length === 0) {
                this.log('没有文件变化，无需备份');
                result.success = true;
                result.endTime = new Date().toISOString();
                return result;
            }

            // 如果有变化的文件，创建备份包
            if (allChangedFiles.length > 0) {
                this.updateProgress({ stage: 'compressing', percent: 30 });

                const archiveName = `backup_inc_${dateStr}.zip`;
                const archivePath = path.join(this.archiveDir, archiveName);

                // 创建临时目录
                const tempDir = path.join(this.basePath, 'temp', `backup_${dateStr}`);
                fs.mkdirSync(tempDir, { recursive: true });

                try {
                    // 复制变化的文件到临时目录
                    this.log('正在准备文件...');
                    for (const file of allChangedFiles) {
                        const destPath = path.join(tempDir, file.sourceId, file.relPath);
                        const destDir = path.dirname(destPath);

                        if (!fs.existsSync(destDir)) {
                            fs.mkdirSync(destDir, { recursive: true });
                        }

                        // 检查源文件是否仍然存在
                        if (!fs.existsSync(file.fullPath)) {
                            this.log(`跳过已删除的文件: ${file.relPath}`, 'warning');
                            file.skipped = true;
                            continue;
                        }

                        try {
                            fs.copyFileSync(file.fullPath, destPath);
                            file.copied = true;
                        } catch (copyError) {
                            this.log(`复制失败，跳过: ${file.relPath} - ${copyError.message}`, 'warning');
                            file.skipped = true;
                        }
                    }

                    // 过滤出成功复制的文件
                    const copiedFiles = allChangedFiles.filter(f => f.copied);

                    if (copiedFiles.length === 0) {
                        this.log('没有可备份的文件');
                        result.success = true;
                        result.endTime = new Date().toISOString();
                        return result;
                    }

                    // 压缩打包
                    this.log(`正在压缩 ${copiedFiles.length} 个文件...`);
                    this.updateProgress({ stage: 'compressing', percent: 50 });

                    await this.createArchive(tempDir, archivePath, config.encryption);

                    const archiveStats = fs.statSync(archivePath);
                    result.archiveName = archiveName;
                    result.archiveSize = archiveStats.size;
                    result.changedCount = copiedFiles.length;

                    this.log(`压缩完成: ${archiveName} (${this.formatBytes(archiveStats.size)})`);

                    // 更新 manifest（只记录成功复制的文件）
                    for (const file of copiedFiles) {
                        const manifestKey = `${file.sourceId}:${file.relPath}`;
                        this.manifest.files[manifestKey] = {
                            hash: file.hash,
                            size: file.size,
                            archive: archiveName,
                            time: dateStr
                        };
                    }

                    // 上传到云端
                    this.updateProgress({ stage: 'uploading', percent: 70 });
                    this.log('正在上传到 Google Drive...');

                    await this.rclone.upload(archivePath, '', (progress) => {
                        this.updateProgress({
                            stage: 'uploading',
                            percent: 70 + Math.round(progress.percent * 0.25),
                            upload: {
                                ...progress,
                                totalBytes: archiveStats.size,
                                total: this.formatBytes(archiveStats.size)
                            }
                        });
                    });

                    result.uploaded = true;
                    this.log('上传完成');

                } finally {
                    // 安全清理临时目录（延迟执行，避免文件锁定问题）
                    this.safeCleanupTemp(tempDir);
                }
            }

            // 保存 manifest
            this.saveManifest();

            // 清理本地旧备份
            this.updateProgress({ stage: 'cleanup', percent: 95 });
            await this.cleanupOldBackups(config.localRetentionDays);

            result.success = true;
            this.log('备份任务完成！');

        } catch (error) {
            result.error = error.message;
            this.log(`备份失败: ${error.message}`, 'error');
            console.error(error);
        } finally {
            this.isRunning = false;
            result.endTime = new Date().toISOString();
            result.duration = Date.now() - startTime;

            // 保存历史
            this.history.push(result);
            this.saveHistory();

            this.updateProgress({ stage: 'done', percent: 100 });
        }

        return result;
    }

    /**
     * 安全清理临时目录（带重试机制）
     */
    safeCleanupTemp(tempDir) {
        if (!tempDir || !fs.existsSync(tempDir)) return;

        const cleanup = (retries = 3) => {
            try {
                fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 });
                console.log('[BackupEngine] 临时目录已清理');
            } catch (error) {
                if (retries > 0) {
                    // 延迟后重试
                    setTimeout(() => cleanup(retries - 1), 2000);
                } else {
                    console.warn('[BackupEngine] 无法清理临时目录，将在下次启动时清理:', error.message);
                }
            }
        };

        // 延迟 1 秒后开始清理，给文件系统时间释放句柄
        setTimeout(() => cleanup(), 1000);
    }

    /**
     * 创建加密压缩包
     */
    createArchive(sourceDir, archivePath, encryptionConfig) {
        return new Promise((resolve, reject) => {
            if (!fs.existsSync(this.sevenZipPath)) {
                reject(new Error(`7-Zip 未找到: ${this.sevenZipPath}`));
                return;
            }

            const args = ['a', '-tzip', '-mx=5', '-r', archivePath, `${sourceDir}\\*`];

            // 如果启用加密
            if (encryptionConfig && encryptionConfig.enabled) {
                const password = this.configManager.getEncryptionPassword();
                if (password) {
                    args.splice(2, 0, `-p${password}`);
                }
            }

            const proc = spawn(this.sevenZipPath, args, { windowsHide: true });

            let stderr = '';
            proc.stderr.on('data', data => { stderr += data.toString(); });

            proc.on('close', (code) => {
                if (code === 0) {
                    resolve(archivePath);
                } else {
                    reject(new Error(`7-Zip 压缩失败 (code ${code}): ${stderr}`));
                }
            });

            proc.on('error', reject);
        });
    }

    /**
     * 清理本地旧备份
     */
    async cleanupOldBackups(retentionDays) {
        if (!retentionDays || retentionDays <= 0) return;

        this.log(`清理 ${retentionDays} 天前的本地备份...`);
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

        const files = fs.readdirSync(this.archiveDir);
        let deletedCount = 0;

        for (const file of files) {
            if (!file.endsWith('.zip')) continue;

            const filePath = path.join(this.archiveDir, file);
            const stats = fs.statSync(filePath);

            if (stats.mtime < cutoffDate) {
                fs.unlinkSync(filePath);
                this.log(`已删除过期备份: ${file}`);
                deletedCount++;
            }
        }

        if (deletedCount > 0) {
            this.log(`共清理 ${deletedCount} 个过期备份文件`);
        }
    }

    /**
     * 获取备份状态
     */
    getStatus() {
        return {
            isRunning: this.isRunning,
            currentTask: this.currentTask,
            manifestCount: Object.keys(this.manifest.files).length,
            lastBackup: this.history.length > 0 ? this.history[this.history.length - 1] : null
        };
    }

    /**
     * 获取备份历史
     */
    getHistory(limit = 20) {
        return this.history.slice(-limit).reverse();
    }

    /**
     * 更新进度
     */
    updateProgress(progress) {
        this.currentTask = progress;
        if (this.onProgress) {
            this.onProgress(progress);
        }
    }

    /**
     * 记录日志
     */
    log(message, level = 'info') {
        const timestamp = new Date().toISOString();
        const logLine = `[${timestamp}] [${level.toUpperCase()}] ${message}`;

        console.log(logLine);

        // 写入日志文件
        const logFile = path.join(this.logsDir, `backup_${new Date().toISOString().slice(0, 10)}.log`);
        fs.appendFileSync(logFile, logLine + '\n');

        if (this.onLog) {
            this.onLog({ timestamp, level, message });
        }
    }

    /**
     * 格式化字节
     */
    formatBytes(bytes) {
        if (!bytes || bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }
}

module.exports = BackupEngine;
