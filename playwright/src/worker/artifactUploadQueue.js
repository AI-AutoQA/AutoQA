const DEFAULT_CONCURRENCY = 2;

export function createArtifactUploadQueue({
  uploadArtifact,
  emitRealtime,
  concurrency = parseInt(process.env.QA_ARTIFACT_UPLOAD_CONCURRENCY || String(DEFAULT_CONCURRENCY), 10),
} = {}) {
  const maxConcurrent = Math.max(1, Number.isFinite(Number(concurrency)) ? Math.floor(Number(concurrency)) : DEFAULT_CONCURRENCY);
  const queue = [];
  const pending = new Set();
  let active = 0;
  let sequence = 0;

  function enqueue(artifact) {
    if (typeof uploadArtifact !== 'function' || !artifact?.filePath) {
      return { queued: false, promise: Promise.resolve(null) };
    }

    const taskId = `artifact-${Date.now()}-${++sequence}`;
    let resolveTask;
    const promise = new Promise((resolve) => {
      resolveTask = resolve;
    });
    pending.add(promise);
    promise.finally(() => pending.delete(promise));

    queue.push({
      taskId,
      artifact,
      resolve: resolveTask,
    });
    pump();

    return { queued: true, taskId, promise };
  }

  async function waitForIdle() {
    while (queue.length > 0 || active > 0 || pending.size > 0) {
      await Promise.allSettled([...pending]);
    }
  }

  function pump() {
    while (active < maxConcurrent && queue.length > 0) {
      const task = queue.shift();
      active += 1;
      runTask(task)
        .catch(() => null);
    }
  }

  async function runTask(task) {
    const startedAt = Date.now();
    const { artifact } = task;
    let result = null;

    try {
      const { onUploaded, onUploadError, realtime, ...uploadArgs } = artifact;
      result = await uploadArtifact(uploadArgs);
      if (result) {
        try { onUploaded?.(result); } catch { /* non-fatal */ }
        await emitArtifactReady({ artifact, uploaded: result, durationMs: Date.now() - startedAt });
      }
    } catch (error) {
      try { artifact.onUploadError?.(error); } catch { /* non-fatal */ }
      await emitArtifactFailed({ artifact, error, durationMs: Date.now() - startedAt });
    } finally {
      active -= 1;
      task.resolve(result);
      pump();
    }

    return result;
  }

  async function emitArtifactReady({ artifact, uploaded, durationMs }) {
    if (typeof emitRealtime !== 'function') return;

    const realtime = artifact.realtime ?? {};
    const artifactSummary = buildArtifactSummary(uploaded, { durationMs });
    const label = uploaded.label ?? uploaded.fileName ?? uploaded.type ?? 'artifact';
    const message = `QA artifact ready: ${label}`;

    await emitRealtime(compactObject({
      eventType: 'EXECUTION_ARTIFACT_READY',
      stage: 'execute',
      status: 'RUNNING',
      log: message,
      message,
      scenario: compactObject({
        scenarioId: uploaded.scenarioId ?? artifact.scenarioId ?? null,
        scenarioIndex: realtime.scenarioIndex ?? null,
      }),
      step: realtime.step ?? null,
      artifact: artifactSummary,
      artifacts: compactObject({
        latest: artifactSummary,
        screenshotUrl: uploaded.type === 'screenshot' ? uploaded.presignedUrl : null,
        videoUrl: uploaded.type === 'video' ? uploaded.presignedUrl : null,
      }),
    })).catch(() => {});
  }

  async function emitArtifactFailed({ artifact, error, durationMs }) {
    if (typeof emitRealtime !== 'function') return;

    const realtime = artifact.realtime ?? {};
    const message = `QA artifact upload failed: ${artifact.label ?? artifact.filePath ?? 'artifact'}`;

    await emitRealtime(compactObject({
      eventType: 'EXECUTION_ARTIFACT_UPLOAD_FAILED',
      stage: 'execute',
      status: 'RUNNING',
      log: message,
      message,
      scenario: compactObject({
        scenarioId: artifact.scenarioId ?? null,
        scenarioIndex: realtime.scenarioIndex ?? null,
      }),
      step: realtime.step ?? null,
      artifact: compactObject({
        type: artifact.type ?? null,
        label: artifact.label ?? null,
        localPath: artifact.filePath ?? null,
        isFailureArtifact: artifact.isFailureArtifact ?? null,
        durationMs,
        error: String(error?.message ?? error ?? 'unknown artifact upload error'),
      }),
    })).catch(() => {});
  }

  return {
    enqueue,
    waitForIdle,
    get activeCount() {
      return active;
    },
    get queuedCount() {
      return queue.length;
    },
    get pendingCount() {
      return pending.size;
    },
  };
}

function buildArtifactSummary(uploaded, { durationMs }) {
  return compactObject({
    type: uploaded.type ?? null,
    scenarioId: uploaded.scenarioId ?? null,
    fileName: uploaded.fileName ?? null,
    label: uploaded.label ?? null,
    localPath: uploaded.localPath ?? null,
    s3Url: uploaded.s3Url ?? null,
    presignedUrl: uploaded.presignedUrl ?? null,
    contentType: uploaded.contentType ?? null,
    isFailureArtifact: uploaded.isFailureArtifact ?? null,
    durationMs,
  });
}

function compactObject(value) {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
}
