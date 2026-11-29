'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const DEFAULT_FEEDBACK_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbwmHqvz6EbE-UrZY68sZV41CQMUhS2mz7QGAlIiWCuErtZoav2y2QhYa4gNWIEleaRy/exec';

function forwardFeedbackToWebhook(webhookUrl, data) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(data);
    const targetUrl = new URL(webhookUrl);

    const sendReq = (u, redirects = 0) => {
      if (redirects > 5) return reject(new Error('Too many redirects'));
      const transport = u.protocol === 'https:' ? https : http;
      const request = transport.request(u, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData)
        },
        timeout: 9000
      }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          const nextUrl = new URL(response.headers.location, u);
          const getTransport = nextUrl.protocol === 'https:' ? https : http;
          getTransport.get(nextUrl, { timeout: 9000 }, (rRes) => {
            let b = '';
            rRes.on('data', chunk => b += chunk);
            rRes.on('end', () => resolve({ status: rRes.statusCode, body: b }));
          }).on('error', reject);
          return;
        }
        let b = '';
        response.on('data', chunk => b += chunk);
        response.on('end', () => resolve({ status: response.statusCode, body: b }));
      });
      request.on('error', reject);
      request.on('timeout', () => {
        request.destroy();
        reject(new Error('Webhook request timed out'));
      });
      request.write(postData);
      request.end();
    };

    sendReq(targetUrl);
  });
}

async function submitFeedback(feedbackData, config) {
  try {
    const dataDir = path.join(__dirname, '..', 'data');
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const localFile = path.join(dataDir, 'feedbacks.jsonl');
    fs.appendFileSync(localFile, JSON.stringify(feedbackData) + '\n', 'utf8');
  } catch (err) {
    console.error('[Feedback] Local save error:', err.message);
  }

  const webhookUrl = process.env.FEEDBACK_WEBHOOK_URL || config?.feedbackWebhookUrl || DEFAULT_FEEDBACK_WEBHOOK_URL;
  let webhookSuccess = false;
  let webhookError = null;

  if (webhookUrl) {
    try {
      await forwardFeedbackToWebhook(webhookUrl, feedbackData);
      webhookSuccess = true;
    } catch (whErr) {
      webhookError = whErr.message;
      console.error('[Feedback] Webhook forward error:', whErr.message);
    }
  }

  return { webhookSuccess, webhookError };
}

module.exports = {
  DEFAULT_FEEDBACK_WEBHOOK_URL,
  forwardFeedbackToWebhook,
  submitFeedback
};
