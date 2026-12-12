import { randomUUID } from 'node:crypto';
import { httpError } from './http-utils.js';

const MAX_FINISHED_JOBS = 50;
const MAX_LOGS_PER_JOB = 300;

function progressLine(event, v, fallback) {
  switch (event) {
    case 'meeting.round_start': return `Starting round ${v.round}`;
    case 'meeting.waiting_summary': return `Waiting for a summary from ${v.tool}`;
    case 'meeting.waiting': return `Waiting for ${v.ids.join(', ')}`;
    case 'meeting.participant_start': return `${v.id} is preparing an answer`;
    case 'meeting.participant_retry': return `Retrying ${v.id} in ${Math.ceil(v.retryMs / 1000)}s`;
    case 'meeting.participant_done': return `${v.id} · ${v.status === 'ok' ? 'Answered' : v.status.replaceAll('_', ' ')}`;
    case 'meeting.summary_start': return `${v.tool} is writing the summary`;
    case 'meeting.round_finished': return `Round ${v.round} · ${v.status}`;
    case 'run.started': return `Starting relay on ${v.branch}`;
    case 'run.branch_returned': return `Returned to ${v.branch}`;
    case 'run.stash_restored': return `Restored ${v.count} stashed files`;
    case 'run.stash_conflict': return 'Resolve conflicts before restoring stashed changes.';
    case 'run.worktree_ready': return `Worktree ready at ${v.worktreePath}`;
    case 'run.worktree_removed': return 'Clean worktree removed';
    case 'run.step_start': return `${v.tool} · ${v.step} in progress`;
    case 'run.step_end': return `${v.step} · ${v.ok ? 'Completed' : 'Failed'}`;
    case 'run.step_retry': return `Retrying ${v.step} in ${v.delaySec}s`;
    case 'run.committed': return `Round ${v.round} committed · ${v.changedFiles} files changed`;
    case 'run.check_start': return `Running checks for round ${v.round}`;
    case 'run.check_end': return `Round ${v.round} · Checks ${v.passed ? 'passed' : 'failed'}`;
    case 'run.screenshot_note': return 'A screenshot could not be captured. See the check results.';
    case 'run.verdict': return `Round ${v.round} · ${v.verdict} · ${v.requiredFixes} required fixes`;
    case 'run.finished': return `Relay · ${v.status.replaceAll('_', ' ')}`;
    default: return String(fallback ?? '');
  }
}

export function createJobManager(sse) {
  const jobs = new Map();

  function summary(job) {
    return {
      jobId: job.jobId,
      kind: job.kind,
      lockKey: job.lockKey,
      targetId: job.targetId,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      exitCode: job.exitCode,
      error: job.error,
      logs: job.logs,
    };
  }

  function pruneFinished() {
    const finished = [...jobs.values()].filter(job => job.status !== 'running');
    while (finished.length > MAX_FINISHED_JOBS) {
      const oldest = finished.shift();
      jobs.delete(oldest.jobId);
    }
  }

  function getActiveByLock(lockKey) {
    for (const job of jobs.values()) {
      if (job.status === 'running' && job.lockKey === lockKey) return job;
    }
    return null;
  }

  function getActiveByTarget(targetId) {
    if (!targetId) return null;
    for (const job of jobs.values()) {
      if (job.status === 'running' && job.targetId === targetId) return job;
    }
    return null;
  }

  function start({ kind, lockKey, targetId = null, busyMessage = 'Wait for the current task to finish or stop it first.', runner }) {
    if (lockKey && getActiveByLock(lockKey)) {
      throw httpError(409, busyMessage, 'JOB_CONFLICT');
    }
    const jobId = `job-${randomUUID()}`;
    const controller = new AbortController();
    const job = {
      jobId,
      kind,
      lockKey,
      targetId,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      error: null,
      logs: [],
      cancelRequested: false,
      controller,
      promise: null,
    };
    jobs.set(jobId, job);
    sse.broadcast('job.started', {
      jobId,
      kind,
      targetId,
      startedAt: job.startedAt,
    });

    const log = item => {
      const entry = item && typeof item === 'object'
        ? {
            time: new Date().toISOString(),
            line: progressLine(item.event, item.vars ?? {}, item.line),
            ...(item.event ? { event: String(item.event) } : {}),
            ...(item.vars ? { vars: item.vars } : {}),
          }
        : { time: new Date().toISOString(), line: String(item) };
      job.logs.push(entry);
      if (job.logs.length > MAX_LOGS_PER_JOB) job.logs.shift();
      sse.broadcast('job.log', { jobId, targetId: job.targetId, ...entry });
    };

    const setTargetId = nextId => {
      job.targetId = nextId;
    };

    const setLockKey = nextKey => {
      job.lockKey = nextKey;
    };

    const promise = (async () => {
      try {
        const result = await runner({ signal: controller.signal, log, setTargetId, setLockKey, jobId });
        const exitCode = typeof result === 'number' ? result : (result?.exitCode ?? 0);
        job.exitCode = exitCode;
        job.status = job.cancelRequested || controller.signal.aborted
          ? 'cancelled'
          : exitCode === 0 ? 'done' : 'failed';
      } catch (error) {
        job.error = error.message;
        job.exitCode = 1;
        job.status = job.cancelRequested || controller.signal.aborted ? 'cancelled' : 'failed';
      } finally {
        job.finishedAt = new Date().toISOString();
        sse.broadcast('job.finished', {
          jobId,
          kind,
          targetId: job.targetId,
          status: job.status,
          exitCode: job.exitCode,
          error: job.error,
          finishedAt: job.finishedAt,
        });
        pruneFinished();
      }
    })();

    job.promise = promise;
    return job;
  }

  async function cancel(jobId) {
    const job = jobs.get(jobId);
    if (!job) throw httpError(404, `Job ${jobId} was not found.`, 'JOB_NOT_FOUND');
    if (job.status === 'running') {
      job.cancelRequested = true;
      job.controller.abort();
      await job.promise.catch(() => {});
    }
    return summary(job);
  }

  async function cancelAll() {
    const active = [...jobs.values()].filter(job => job.status === 'running');
    for (const job of active) {
      job.cancelRequested = true;
      job.controller.abort();
    }
    await Promise.allSettled(active.map(job => job.promise));
  }

  function list() {
    return [...jobs.values()].map(summary).reverse();
  }

  function get(jobId) {
    const job = jobs.get(jobId);
    return job ? summary(job) : null;
  }

  return { start, cancel, cancelAll, list, get, getActiveByLock, getActiveByTarget };
}
