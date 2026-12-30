import crypto from 'crypto';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { sheetsRouter } from './server/sheets';
import { emailRouter } from './server/email';
import { driveRouter } from './server/drive';
import { scrapeProductDetails } from './server/scraper';
import {
  getAgentStateAsync,
  updateAgentConfig,
  runServerAgentCheck,
  startServerBackgroundScheduler,
  requestServerAgentCancel,
  sanitizeAgentState,
} from './server/agentTask';

function verifyAgentSecret(req: express.Request): boolean {
  const configured = process.env.AGENT_TRIGGER_SECRET;
  if (!configured) return false;
  const provided = req.headers['x-agent-secret'];
  if (typeof provided !== 'string' || !provided) return false;
  const expectedBuf = Buffer.from(configured, 'utf-8');
  const providedBuf = Buffer.from(provided, 'utf-8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function isSameOriginUiRequest(req: express.Request): boolean {
  if (req.headers['x-requested-with'] !== 'PriceTrackerUI') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    const forwardedHost = typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
    const requestHost = forwardedHost || req.headers.host || '';
    return Boolean(requestHost) && originHost === requestHost;
  } catch {
    return false;
  }
}

const app = express();
app.use(express.json({ limit: '5mb' }));

const PORT = 3000;

// Health check endpoint
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Mount modular Routers
app.use('/api/sheets', sheetsRouter);
app.use('/api/email', emailRouter);
app.use('/api/drive', driveRouter);

// Server-side continuous background agent endpoints
app.get('/api/agent/state', async (_req, res) => {
  const state = await getAgentStateAsync();
  res.json(sanitizeAgentState(state));
});

app.post('/api/agent/config', async (req, res) => {
  const updated = await updateAgentConfig(req.body || {});
  res.json(sanitizeAgentState(updated));
});

// Fire-and-forget UI trigger so mobile browsers (e.g., Android Chrome) can close/lock immediately
app.post('/api/agent/run', async (req, res) => {
  if (!verifyAgentSecret(req) && !isSameOriginUiRequest(req)) {
    return res.status(403).json({ error: 'Forbidden: trigger must come from the app UI or include a valid X-Agent-Secret header.' });
  }

  try {
    const body = req.body || {};
    if (
      Array.isArray(body.products) ||
      body.scheduleInterval ||
      body.sheetInfo !== undefined ||
      body.emailSettings ||
      body.googleToken !== undefined
    ) {
      await updateAgentConfig(body);
    }

    const current = await getAgentStateAsync();
    if (current.isRunning) {
      return res.status(200).json({ started: false, alreadyRunning: true, ...sanitizeAgentState(current) });
    }
    if (!current.products || current.products.length === 0) {
      return res.status(400).json({ error: 'No products configured to check.', started: false });
    }

    // Launch asynchronously on the server and return immediately (202 Accepted)
    runServerAgentCheck({ source: 'ui' }).catch((err) => {
      console.error('Background server check failed:', err);
    });

    return res.status(202).json({
      started: true,
      ...sanitizeAgentState({
        ...current,
        isRunning: true,
        checkProgress: { current: 0, total: current.products.length },
      }),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Server check failed' });
  }
});

// Authenticated external trigger for Google Apps Script / Cloud Scheduler / GitHub Actions cron
app.post('/api/agent/trigger', async (req, res) => {
  if (!process.env.AGENT_TRIGGER_SECRET) {
    return res.status(503).json({
      error: 'AGENT_TRIGGER_SECRET is not configured on the server. Set it in Settings -> Secrets first.',
    });
  }
  if (!verifyAgentSecret(req)) {
    return res.status(401).json({ error: 'Invalid or missing X-Agent-Secret header.' });
  }

  const waitForCompletion = req.body?.wait !== false;

  try {
    if (!waitForCompletion) {
      const current = await getAgentStateAsync();
      if (!current.isRunning && current.products.length > 0) {
        runServerAgentCheck({ source: 'external_trigger' }).catch((err) => {
          console.error('External trigger background check failed:', err);
        });
        return res.status(202).json({ ok: true, started: true, productCount: current.products.length });
      }
      return res.status(200).json({ ok: true, started: false, alreadyRunning: current.isRunning, productCount: current.products.length });
    }

    const result = await runServerAgentCheck({ source: 'external_trigger' });
    return res.json({
      ok: true,
      started: result.started,
      cancelled: result.cancelled,
      lastRunTime: result.state.lastRunTime,
      nextRunTime: result.state.nextRunTime,
      products: result.state.products,
      priceDrops: result.priceDrops,
      productCount: result.state.products.length,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err.message || 'External trigger failed' });
  }
});

app.post('/api/agent/reset', (req, res) => {
  if (!verifyAgentSecret(req) && !isSameOriginUiRequest(req)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  requestServerAgentCancel();
  res.json({ status: 'ok', message: 'Agent running state reset successfully' });
});

// Product Scraping endpoint
app.post('/api/scrape', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'Valid URL is required' });
    }

    const scrapedData = await scrapeProductDetails(url);
    return res.json(scrapedData);
  } catch (error: any) {
    console.error('Error in /api/scrape:', error);
    return res.status(500).json({ error: error.message || 'Scrape operation failed' });
  }
});

// Start warm-instance background scheduler fallback in Node.js
startServerBackgroundScheduler();

// Vite Middleware & Static Server
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
