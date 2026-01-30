/**
 * rclone 封装模块
 * 负责与 Google Drive 交互
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

class RcloneWrapper {
    constructor(basePath) {
        this.basePath = basePath;
        this.rclonePath = path.join(basePath, 'bin', 'rclone.exe');
        this.remoteName = 'gdrive';
        this.remotePath = 'backups/gege_drive';
    }

    /**
     * 设置远程配置
     */
    setRemote(remoteName, remotePath) {
        this.remoteName = remoteName;
        this.remotePath = remotePath;
    }

    /**
     * 检查 rclone 是否可用
     */
    checkInstallation() {
        if (!fs.existsSync(this.rclonePath)) {
            return {
                success: false,
                error: `rclone 未找到: ${this.rclonePath}`,
                hint: '请下载 rclone 并放置到 bin 目录'
            };
        }
        return { success: true };
    }

    /**
     * 检查远程配置是否存在
     */
    async checkConnection() {
        const check = this.checkInstallation();
        if (!check.success) return check;

        try {
            const result = await this.execCommand(['listremotes']);
            const remotes = result.stdout.split('\n').map(r => r.trim()).filter(r => r);

            if (remotes.includes(`${this.remoteName}:`)) {
                return { success: true, remotes };
            } else {
                return {
                    success: false,
                    error: `未找到远程配置: ${this.remoteName}`,
                    hint: `请运行 "rclone config" 创建名为 "${this.remoteName}" 的配置`,
                    remotes
                };
            }
        } catch (error) {
            return {
                success: false,
                error: error.message
            };
        }
    }

    /**
     * 获取云盘容量信息
     */
    async getQuota() {
        const check = this.checkInstallation();
        if (!check.success) throw new Error(check.error);

        try {
            const result = await this.execCommand(['about', `${this.remoteName}:`, '--json']);
            const data = JSON.parse(result.stdout);

            return {
                total: data.total || 0,
                used: data.used || 0,
                free: data.free || 0,
                trashed: data.trashed || 0,
                totalFormatted: this.formatBytes(data.total),
                usedFormatted: this.formatBytes(data.used),
                freeFormatted: this.formatBytes(data.free),
                usedPercent: data.total > 0 ? Math.round((data.used / data.total) * 100) : 0
            };
        } catch (error) {
            console.error('[RcloneWrapper] 获取容量失败:', error.message);
            throw error;
        }
    }

    /**
     * 列出远程文件
     */
    async listFiles(remotePath = '') {
        const check = this.checkInstallation();
        if (!check.success) throw new Error(check.error);

        const fullPath = remotePath
            ? `${this.remoteName}:${this.remotePath}/${remotePath}`
            : `${this.remoteName}:${this.remotePath}`;

        try {
            const result = await this.execCommand(['lsjson', fullPath]);
            const files = JSON.parse(result.stdout || '[]');

            return files.map(f => ({
                name: f.Name,
                path: f.Path,
                size: f.Size,
                sizeFormatted: this.formatBytes(f.Size),
                modTime: f.ModTime,
                isDir: f.IsDir
            }));
        } catch (error) {
            // 如果目录不存在，返回空数组
            if (error.message.includes('directory not found')) {
                return [];
            }
            throw error;
        }
    }

    /**
     * 上传文件（带进度回调和断点续传）
     */
    async upload(localPath, remotePath, onProgress) {
        const check = this.checkInstallation();
        if (!check.success) throw new Error(check.error);

        const fullRemotePath = remotePath
            ? `${this.remoteName}:${this.remotePath}/${remotePath}`
            : `${this.remoteName}:${this.remotePath}`;

        return new Promise((resolve, reject) => {
            const args = [
                'copy',
                localPath,
                fullRemotePath,
                '--progress',
                '--stats', '1s',
                '--stats-one-line',
                '--retries', '3',           // 失败重试3次
                '--retries-sleep', '5s',    // 重试间隔5秒
                '--low-level-retries', '10' // 底层重试10次（断点续传关键）
            ];

            console.log('[RcloneWrapper] 开始上传:', localPath);
            const proc = spawn(this.rclonePath, args);

            // 保存进程引用以便取消
            this.currentUploadProcess = proc;

            let lastProgress = 0;
            let stdout = '';
            let stderr = '';

            proc.stdout.on('data', (data) => {
                const output = data.toString();
                stdout += output;

                // 解析进度
                const progress = this.parseProgress(output);
                if (progress && progress.percent !== lastProgress) {
                    lastProgress = progress.percent;
                    if (onProgress) {
                        onProgress(progress);
                    }
                }
            });

            proc.stderr.on('data', (data) => {
                stderr += data.toString();
            });

            proc.on('close', (code) => {
                this.currentUploadProcess = null;
                if (code === 0) {
                    console.log('[RcloneWrapper] 上传完成');
                    resolve({ success: true, stdout, stderr });
                } else if (code === null) {
                    // 被取消
                    resolve({ success: false, cancelled: true });
                } else {
                    console.error('[RcloneWrapper] 上传失败:', stderr);
                    reject(new Error(`上传失败 (code ${code}): ${stderr}`));
                }
            });

            proc.on('error', (error) => {
                this.currentUploadProcess = null;
                reject(error);
            });
        });
    }

    /**
     * 取消当前上传
     */
    cancelUpload() {
        if (this.currentUploadProcess) {
            console.log('[RcloneWrapper] 取消上传');
            this.currentUploadProcess.kill('SIGTERM');
            this.currentUploadProcess = null;
            return true;
        }
        return false;
    }

    /**
     * 下载文件（带进度回调）
     */
    async download(remotePath, localPath, onProgress) {
        const check = this.checkInstallation();
        if (!check.success) throw new Error(check.error);

        const fullRemotePath = `${this.remoteName}:${this.remotePath}/${remotePath}`;

        // 确保本地目录存在
        const localDir = path.dirname(localPath);
        if (!fs.existsSync(localDir)) {
            fs.mkdirSync(localDir, { recursive: true });
        }

        return new Promise((resolve, reject) => {
            const args = [
                'copy',
                fullRemotePath,
                localDir,
                '--progress',
                '--stats', '1s',
                '--stats-one-line'
            ];

            console.log('[RcloneWrapper] 开始下载:', remotePath);
            const proc = spawn(this.rclonePath, args);

            let lastProgress = 0;
            let stdout = '';
            let stderr = '';

            proc.stdout.on('data', (data) => {
                const output = data.toString();
                stdout += output;

                const progress = this.parseProgress(output);
                if (progress && progress.percent !== lastProgress) {
                    lastProgress = progress.percent;
                    if (onProgress) {
                        onProgress(progress);
                    }
                }
            });

            proc.stderr.on('data', (data) => {
                stderr += data.toString();
            });

            proc.on('close', (code) => {
                if (code === 0) {
                    console.log('[RcloneWrapper] 下载完成');
                    resolve({ success: true, stdout, stderr });
                } else {
                    reject(new Error(`下载失败 (code ${code}): ${stderr}`));
                }
            });

            proc.on('error', (error) => {
                reject(error);
            });
        });
    }

    /**
     * 删除远程文件
     */
    async deleteFile(remotePath) {
        const check = this.checkInstallation();
        if (!check.success) throw new Error(check.error);

        const fullPath = `${this.remoteName}:${this.remotePath}/${remotePath}`;

        try {
            await this.execCommand(['delete', fullPath]);
            console.log('[RcloneWrapper] 已删除:', remotePath);
            return { success: true };
        } catch (error) {
            throw error;
        }
    }

    /**
     * 执行 rclone 命令
     */
    execCommand(args) {
        return new Promise((resolve, reject) => {
            const proc = spawn(this.rclonePath, args);

            let stdout = '';
            let stderr = '';

            proc.stdout.on('data', (data) => {
                stdout += data.toString();
            });

            proc.stderr.on('data', (data) => {
                stderr += data.toString();
            });

            proc.on('close', (code) => {
                if (code === 0) {
                    resolve({ stdout, stderr, code });
                } else {
                    reject(new Error(stderr || `Command failed with code ${code}`));
                }
            });

            proc.on('error', (error) => {
                reject(error);
            });
        });
    }

    /**
     * 解析进度输出
     */
    parseProgress(output) {
        const idx = output.lastIndexOf('Transferred:');
        if (idx === -1) return null;

        const line = output.slice(idx).split(/\r?\n/)[0] || '';

        const withTotal = line.match(/Transferred:\s*([^/]+?)\s*\/\s*([^,]+?),\s*(\d+)%/);
        const simple = withTotal ? null : line.match(/Transferred:\s*([^,]+?),\s*(\d+)%/);
        const speedMatch = line.match(/,\s*\d+%,\s*([^,]+?\/s)/);
        const etaMatch = line.match(/ETA\s+([^,]+?)(\s*,\s*.*)?$/);

        const transferredPart = withTotal ? withTotal[1].trim() : (simple ? simple[1].trim() : null);
        const totalPart = withTotal ? withTotal[2].trim() : null;
        const percent = parseInt((withTotal ? withTotal[3] : (simple ? simple[2] : 'NaN')), 10);

        if (!Number.isFinite(percent)) return null;

        const transferredBytes = transferredPart ? this.parseSizeToBytes(transferredPart) : null;
        const totalBytes = totalPart ? this.parseSizeToBytes(totalPart) : null;

        const speed = speedMatch ? speedMatch[1].trim() : null;
        const speedBytes = speed ? this.parseSizeToBytes(speed.replace(/\/s$/i, '').trim()) : null;

        let eta = etaMatch ? (etaMatch[1] || '').trim() : null;
        if (!eta && totalBytes != null && transferredBytes != null && speedBytes != null && speedBytes > 0) {
            const remainingSeconds = Math.max(0, Math.round((totalBytes - transferredBytes) / speedBytes));
            eta = this.formatDuration(remainingSeconds);
        }

        return {
            percent,
            transferred: transferredPart,
            total: totalPart,
            transferredBytes,
            totalBytes,
            speed,
            speedBytes,
            eta
        };
    }

    /**
     * 格式化字节数
     */
    formatBytes(bytes) {
        if (!bytes || bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }

    parseSizeToBytes(text) {
        const trimmed = (text || '').trim();
        const match = trimmed.match(/^([\d.]+)\s*([a-zA-Z]+)?$/);
        if (!match) return null;

        const value = parseFloat(match[1]);
        if (!Number.isFinite(value)) return null;

        const unitRaw = (match[2] || 'B').trim();
        const unit = unitRaw.toLowerCase();

        const pow1024 = (p) => Math.round(value * Math.pow(1024, p));
        const pow1000 = (p) => Math.round(value * Math.pow(1000, p));

        if (unit === 'b' || unit === 'bytes') return Math.round(value);
        if (unit === 'kb') return pow1000(1);
        if (unit === 'mb') return pow1000(2);
        if (unit === 'gb') return pow1000(3);
        if (unit === 'tb') return pow1000(4);
        if (unit === 'pb') return pow1000(5);

        if (unit === 'kib') return pow1024(1);
        if (unit === 'mib') return pow1024(2);
        if (unit === 'gib') return pow1024(3);
        if (unit === 'tib') return pow1024(4);
        if (unit === 'pib') return pow1024(5);

        if (unit === 'k') return pow1024(1);
        if (unit === 'm') return pow1024(2);
        if (unit === 'g') return pow1024(3);
        if (unit === 't') return pow1024(4);
        if (unit === 'p') return pow1024(5);

        return null;
    }

    formatDuration(totalSeconds) {
        const seconds = Math.max(0, Math.floor(totalSeconds || 0));
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = seconds % 60;
        if (h > 0) {
            return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
        }
        return `${m}:${s.toString().padStart(2, '0')}`;
    }
}

module.exports = RcloneWrapper;
