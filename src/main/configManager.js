/**
 * 配置管理器
 * 负责读写配置文件、备份源管理
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class ConfigManager {
    constructor(basePath) {
        this.basePath = basePath;
        this.configPath = path.join(basePath, 'data', 'config.json');
        this.config = null;
        this.encryptionKey = 'gege-drive-backup-key-2024'; // 简单加密密钥
    }

    /**
     * 初始化配置管理器
     */
    init() {
        // 确保数据目录存在
        const dataDir = path.join(this.basePath, 'data');
        if (!fs.existsSync(dataDir)) {
            fs.mkdirSync(dataDir, { recursive: true });
        }

        // 加载或创建配置
        if (fs.existsSync(this.configPath)) {
            this.load();
        } else {
            this.config = this.getDefaultConfig();
            this.save();
        }
        return this.config;
    }

    /**
     * 获取默认配置
     */
    getDefaultConfig() {
        return {
            backupSources: [],
            encryption: {
                enabled: true,
                password: ''
            },
            cloud: {
                remoteName: 'gdrive',
                remotePath: 'backups/gege_drive'
            },
            localRetentionDays: 7,
            settings: {
                autoStart: false,
                minimizeToTray: true,
                notifications: true
            }
        };
    }

    /**
     * 加载配置
     */
    load() {
        try {
            const data = fs.readFileSync(this.configPath, 'utf-8');
            this.config = JSON.parse(data);
            console.log('[ConfigManager] 配置已加载');
        } catch (error) {
            console.error('[ConfigManager] 加载配置失败:', error.message);
            this.config = this.getDefaultConfig();
        }
        return this.config;
    }

    /**
     * 保存配置
     */
    save() {
        try {
            const dataDir = path.dirname(this.configPath);
            if (!fs.existsSync(dataDir)) {
                fs.mkdirSync(dataDir, { recursive: true });
            }
            fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
            console.log('[ConfigManager] 配置已保存');
            return true;
        } catch (error) {
            console.error('[ConfigManager] 保存配置失败:', error.message);
            return false;
        }
    }

    /**
     * 获取配置
     */
    getConfig() {
        return this.config;
    }

    /**
     * 更新配置
     */
    updateConfig(updates) {
        this.config = { ...this.config, ...updates };
        return this.save();
    }

    // ========== 备份源管理 ==========

    /**
     * 获取所有备份源
     */
    getSources() {
        return this.config.backupSources || [];
    }

    /**
     * 添加备份源
     */
    addSource(source) {
        const normalizeIgnore = (ignore) => {
            const rawPatterns = ignore && (typeof ignore.patterns === 'string' || Array.isArray(ignore.patterns))
                ? ignore.patterns
                : [];
            const patterns = (typeof rawPatterns === 'string' ? rawPatterns.split(/\r?\n/) : rawPatterns)
                .map(p => String(p).trim())
                .filter(Boolean);

            const dirs = ignore && Array.isArray(ignore.dirs) ? ignore.dirs : [];
            const exts = ignore && Array.isArray(ignore.exts) ? ignore.exts : [];
            const normalizedDirs = dirs.map(d => String(d).trim()).filter(Boolean);
            const normalizedExts = exts
                .map(e => String(e).trim())
                .filter(Boolean)
                .map(e => e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`);
            return { patterns, dirs: normalizedDirs, exts: normalizedExts };
        };

        const newSource = {
            id: this.generateId(),
            name: source.name,
            path: source.path,
            enabled: source.enabled !== false,
            schedule: source.schedule || 'daily',
            time: source.time || '22:00',
            ignore: normalizeIgnore(source.ignore),
            createdAt: new Date().toISOString()
        };

        // 检查路径是否存在
        if (!fs.existsSync(source.path)) {
            throw new Error(`路径不存在: ${source.path}`);
        }

        // 检查是否重复
        const exists = this.config.backupSources.some(s => s.path === source.path);
        if (exists) {
            throw new Error(`该路径已存在备份配置: ${source.path}`);
        }

        this.config.backupSources.push(newSource);
        this.save();
        console.log('[ConfigManager] 已添加备份源:', newSource.name);
        return newSource;
    }

    /**
     * 更新备份源
     */
    updateSource(id, updates) {
        const index = this.config.backupSources.findIndex(s => s.id === id);
        if (index === -1) {
            throw new Error(`未找到备份源: ${id}`);
        }

        if (updates && typeof updates.path === 'string') {
            const nextPath = updates.path;
            if (!fs.existsSync(nextPath)) {
                throw new Error(`路径不存在: ${nextPath}`);
            }
            const exists = this.config.backupSources.some(s => s.id !== id && s.path === nextPath);
            if (exists) {
                throw new Error(`该路径已存在备份配置: ${nextPath}`);
            }
        }

        let nextUpdates = updates;
        if (updates && updates.ignore) {
            const rawPatterns = typeof updates.ignore.patterns === 'string' || Array.isArray(updates.ignore.patterns)
                ? updates.ignore.patterns
                : [];
            const patterns = (typeof rawPatterns === 'string' ? rawPatterns.split(/\r?\n/) : rawPatterns)
                .map(p => String(p).trim())
                .filter(Boolean);

            const dirs = Array.isArray(updates.ignore.dirs) ? updates.ignore.dirs : [];
            const exts = Array.isArray(updates.ignore.exts) ? updates.ignore.exts : [];
            nextUpdates = {
                ...updates,
                ignore: {
                    patterns,
                    dirs: dirs.map(d => String(d).trim()).filter(Boolean),
                    exts: exts
                        .map(e => String(e).trim())
                        .filter(Boolean)
                        .map(e => e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`)
                }
            };
        }

        this.config.backupSources[index] = {
            ...this.config.backupSources[index],
            ...nextUpdates,
            updatedAt: new Date().toISOString()
        };
        this.save();
        return this.config.backupSources[index];
    }

    /**
     * 删除备份源
     */
    deleteSource(id) {
        const index = this.config.backupSources.findIndex(s => s.id === id);
        if (index === -1) {
            throw new Error(`未找到备份源: ${id}`);
        }

        const deleted = this.config.backupSources.splice(index, 1)[0];
        this.save();
        console.log('[ConfigManager] 已删除备份源:', deleted.name);
        return deleted;
    }

    /**
     * 切换备份源启用状态
     */
    toggleSource(id) {
        const source = this.config.backupSources.find(s => s.id === id);
        if (!source) {
            throw new Error(`未找到备份源: ${id}`);
        }
        source.enabled = !source.enabled;
        this.save();
        return source;
    }

    // ========== 加密相关 ==========

    /**
     * 设置加密密码
     */
    setEncryptionPassword(password) {
        // 简单加密存储（生产环境建议使用更安全的方式）
        const encrypted = this.simpleEncrypt(password);
        this.config.encryption.password = encrypted;
        this.config.encryption.enabled = true;
        this.save();
    }

    /**
     * 获取解密后的密码
     */
    getEncryptionPassword() {
        if (!this.config.encryption.password) {
            return '';
        }
        return this.simpleDecrypt(this.config.encryption.password);
    }

    /**
     * 简单加密
     */
    simpleEncrypt(text) {
        if (!text) return '';
        const cipher = crypto.createCipheriv(
            'aes-256-cbc',
            crypto.scryptSync(this.encryptionKey, 'salt', 32),
            Buffer.alloc(16, 0)
        );
        let encrypted = cipher.update(text, 'utf8', 'hex');
        encrypted += cipher.final('hex');
        return encrypted;
    }

    /**
     * 简单解密
     */
    simpleDecrypt(encrypted) {
        if (!encrypted) return '';
        try {
            const decipher = crypto.createDecipheriv(
                'aes-256-cbc',
                crypto.scryptSync(this.encryptionKey, 'salt', 32),
                Buffer.alloc(16, 0)
            );
            let decrypted = decipher.update(encrypted, 'hex', 'utf8');
            decrypted += decipher.final('utf8');
            return decrypted;
        } catch (error) {
            console.error('[ConfigManager] 解密失败');
            return '';
        }
    }

    /**
     * 生成唯一ID
     */
    generateId() {
        return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
    }
}

module.exports = ConfigManager;
