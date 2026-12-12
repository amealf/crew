export function createSseHub() {
  const clients = new Set();
  let lastHandoff = null;

  const keepalive = setInterval(() => {
    for (const res of clients) {
      try { res.write(': ping\n\n'); }
      catch { clients.delete(res); }
    }
  }, 15_000);
  keepalive.unref();

  function addClient(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    clients.add(res);
    // A meeting can start while the new-task tab is still loading its first screen.
    if (lastHandoff) {
      const since = Number(new URL(req.url, 'http://localhost').searchParams.get('handoffSince'));
      if (since > 0 && since <= lastHandoff.at && Date.now() - lastHandoff.at < 60_000) {
        res.write(lastHandoff.frame);
      }
    }
    const cleanup = () => { clients.delete(res); };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  function broadcast(event, payload) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    if (event === 'meeting.updated' && payload?.reason === 'created' && payload.fromController) {
      lastHandoff = { at: Date.now(), frame };
    }
    for (const res of clients) {
      try { res.write(frame); }
      catch { clients.delete(res); }
    }
  }

  function closeAll() {
    clearInterval(keepalive);
    for (const res of clients) {
      try { res.end(); } catch { /* ignore */ }
    }
    clients.clear();
  }

  return { addClient, broadcast, closeAll };
}
