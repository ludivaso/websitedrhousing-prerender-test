#!/usr/bin/env node
'use strict';

/**
 * Prerender script (assumes `dist/` already exists).
 *
 * - Starts a lightweight static server (http-server)
 * - Waits until server is ready
 * - Uses Puppeteer to visit each route from prerender-routes.json
 * - Writes final HTML to dist/<route>/index.html
 *
 * Environment:
 * - PORT (default 8080)
 * - BASE_URL (default http://localhost:PORT)
 *
 * Notes:
 * - This script intentionally does NOT run the build step.
 * - Ensure `npm run build` has been run prior to calling this script.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const mkdirp = require('mkdirp');
const puppeteer = require('puppeteer');

const ROUTES_FILE = path.resolve(__dirname, '..', 'prerender-routes.json');
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const PORT = process.env.PORT || '8080';
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const HEALTH_PATH = '/index.html';
const SERVER_CMD = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const SERVER_ARGS = ['http-server', './dist', '-p', String(PORT), '--silent'];

let serverProcess = null;

function log(...args) {
  console.log('[prerender]', ...args);
}

function error(...args) {
  console.error('[prerender]', ...args);
}

async function waitForServer(url, timeout = 15000, interval = 500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const res = await fetch(url, { method: 'GET' });
      if (res) return;
    } catch (e) {
      // ignore and retry
    }
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(`Server did not respond at ${url} within ${timeout}ms`);
}

function startServer() {
  return new Promise((resolve, reject) => {
    log('Starting static server:', SERVER_CMD, SERVER_ARGS.join(' '));
    serverProcess = spawn(SERVER_CMD, SERVER_ARGS, { stdio: ['ignore', 'pipe', 'pipe'] });

    let started = false;
    let stderr = '';

    serverProcess.stdout?.on('data', data => {
      const s = String(data).trim();
      if (!started && s.length) {
        started = true;
        log('Server stdout:', s.split('\n')[0]);
        resolve(serverProcess);
      }
    });

    serverProcess.stderr?.on('data', data => {
      const s = String(data);
      stderr += s;
      if (!started && /EADDRINUSE|Error|ERR|permission/i.test(s)) {
        reject(new Error(`Server error: ${s}`));
      }
    });

    serverProcess.on('error', err => {
      reject(err);
    });

    setTimeout(() => {
      if (!started) {
        if (serverProcess.exitCode !== null) {
          reject(new Error(`Server process exited early with code ${serverProcess.exitCode}. Stderr: ${stderr}`));
        } else {
          started = true;
          log('No server stdout detected; assuming server started.');
          resolve(serverProcess);
        }
      }
    }, 1200);
  });
}

async function stopServer() {
  if (!serverProcess) return;
  try {
    log('Stopping static server (pid=' + serverProcess.pid + ')');
    serverProcess.kill('SIGTERM');
    await new Promise(resolve => {
      const to = setTimeout(resolve, 2000);
      serverProcess.on('close', () => {
        clearTimeout(to);
        resolve();
      });
    });
  } catch (e) {
    try { serverProcess.kill('SIGKILL'); } catch (_) {}
  } finally {
    serverProcess = null;
  }
}

function safeFilePathForRoute(route) {
  if (!route || route === '/' || route === '') {
    return path.join(DIST_DIR, 'index.html');
  }
  const routePath = route.replace(/^\//, '');
  return path.join(DIST_DIR, routePath, 'index.html');
}

async function prerenderAllRoutes() {
  if (!fs.existsSync(ROUTES_FILE)) {
    throw new Error(`Routes file not found: ${ROUTES_FILE}`);
  }
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error(`Dist directory not found: ${DIST_DIR}. Run the build step first.`);
  }

  const routes = JSON.parse(fs.readFileSync(ROUTES_FILE, 'utf8'));
  if (!Array.isArray(routes) || routes.length === 0) {
    throw new Error('No routes found in prerender-routes.json');
  }

  const browser = await puppeteer.launch({
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    headless: true,
  });

  try {
    const page = await browser.newPage();

    for (const route of routes) {
      const url = `${BASE_URL}${route === '/' ? '' : route}`;
      try {
        log('Visiting', url);
        await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });

        try {
          await page.waitForFunction('window.__PRERENDER_READY === true', { timeout: 2000 });
        } catch (_) {
          // optional readiness signal not present; continue
        }

        await page.waitForTimeout(150);

        const html = await page.content();

        const outPath = safeFilePathForRoute(route);
        mkdirp.sync(path.dirname(outPath));
        fs.writeFileSync(outPath, html, 'utf8');
        log('Wrote prerendered file:', outPath);
      } catch (routeErr) {
        error(`Failed to prerender ${url}:`, routeErr && routeErr.message ? routeErr.message : routeErr);
      }
    }
  } finally {
    try { await browser.close(); } catch (e) { /* ignore */ }
  }
}

async function main() {
  const handleExit = async (signal) => {
    log(`Received ${signal}, cleaning up...`);
    try { await stopServer(); } catch (e) { /* ignore */ }
    process.exit(1);
  };
  process.on('SIGINT', handleExit);
  process.on('SIGTERM', handleExit);
  process.on('uncaughtException', async (err) => {
    error('Uncaught exception:', err);
    try { await stopServer*

