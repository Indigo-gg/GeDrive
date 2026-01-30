/**
 * 任务调度器
 * 基于 node-schedule 实现定时备份
 */

const schedule = require('node-schedule');

class Scheduler {
    constructor(backupEngine, configManager) {
        this.backupEngine = backupEngine;
        this.configManager = configManager;
        this.jobs = new Map(); // sourceId -> job
        this.isEnabled = true;
    }

    /**
     * 初始化调度器
     */
    init() {
        this.refreshJobs();
        console.log('[Scheduler] 调度器已初始化');
    }

    /**
     * 刷新所有调度任务
     */
    refreshJobs() {
        // 取消所有现有任务
        this.cancelAll();

        if (!this.isEnabled) {
            console.log('[Scheduler] 调度器已禁用');
            return;
        }

        const config = this.configManager.getConfig();
        const sources = config.backupSources || [];

        sources.forEach(source => {
            if (source.enabled) {
                this.scheduleSource(source);
            }
        });

        console.log(`[Scheduler] 已创建 ${this.jobs.size} 个调度任务`);
    }

    /**
     * 为单个备份源创建调度
     */
    scheduleSource(source) {
        const { id, name, schedule: scheduleType, time } = source;

        let cronRule;
        const [hour, minute] = (time || '22:00').split(':').map(Number);

        switch (scheduleType) {
            case 'hourly':
                cronRule = `${minute} * * * *`; // 每小时的某分钟
                break;
            case 'daily':
                cronRule = `${minute} ${hour} * * *`; // 每天固定时间
                break;
            case 'weekly':
                cronRule = `${minute} ${hour} * * 0`; // 每周日
                break;
            case 'monthly':
                cronRule = `${minute} ${hour} 1 * *`; // 每月1号
                break;
            default:
                cronRule = `${minute} ${hour} * * *`; // 默认每天
        }

        const job = schedule.scheduleJob(cronRule, async () => {
            console.log(`[Scheduler] 触发定时备份: ${name}`);
            try {
                await this.backupEngine.runBackup(id);
            } catch (error) {
                console.error(`[Scheduler] 备份失败: ${name}`, error);
            }
        });

        if (job) {
            this.jobs.set(id, job);
            const nextRun = job.nextInvocation();
            console.log(`[Scheduler] 已调度: ${name} (${scheduleType}), 下次运行: ${nextRun}`);
        }
    }

    /**
     * 取消单个调度
     */
    cancelJob(sourceId) {
        const job = this.jobs.get(sourceId);
        if (job) {
            job.cancel();
            this.jobs.delete(sourceId);
            console.log(`[Scheduler] 已取消调度: ${sourceId}`);
        }
    }

    /**
     * 取消所有调度
     */
    cancelAll() {
        this.jobs.forEach((job, id) => {
            job.cancel();
        });
        this.jobs.clear();
    }

    /**
     * 启用调度器
     */
    enable() {
        this.isEnabled = true;
        this.refreshJobs();
    }

    /**
     * 禁用调度器
     */
    disable() {
        this.isEnabled = false;
        this.cancelAll();
    }

    /**
     * 获取调度状态
     */
    getStatus() {
        const status = [];

        this.jobs.forEach((job, id) => {
            const nextRun = job.nextInvocation();
            status.push({
                sourceId: id,
                nextRun: nextRun ? nextRun.toISOString() : null,
                isActive: !!nextRun
            });
        });

        return {
            isEnabled: this.isEnabled,
            jobCount: this.jobs.size,
            jobs: status
        };
    }

    /**
     * 销毁调度器
     */
    destroy() {
        this.cancelAll();
        console.log('[Scheduler] 调度器已销毁');
    }
}

module.exports = Scheduler;
