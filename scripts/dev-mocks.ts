import express from 'express';

const sms: any[] = [];
const emails: any[] = [];

const smsApp = express().use(express.json());
smsApp.post('/sms/send', (req, res) => {
  const { to, template, message } = req.body ?? {};
  sms.push({ to, template, message, at: new Date() });
  res.status(200).json({ id: `mock-sms-${sms.length}` });
});
smsApp.get('/__test__/messages', (_q, res) => res.json([...sms].reverse()));

const mailApp = express().use(express.json());
mailApp.post('/smtp/email', (req, res) => {
  const { to, subject, htmlContent } = req.body ?? {};
  emails.push({ to: to?.[0]?.email, subject, htmlContent, at: new Date() });
  res.status(201).json({ messageId: `mock-email-${emails.length}` });
});
mailApp.get('/__test__/emails', (_q, res) => res.json([...emails].reverse()));

const chapaApp = express().use(express.json());
const checkouts = new Map<string, string>();
chapaApp.post('/v1/transaction/initialize', (req, res) => {
  const { tx_ref: reference, amount } = req.body ?? {};
  const amountText = typeof amount === 'number' ? String(amount) : amount;
  if (
    typeof reference !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(reference) ||
    typeof amountText !== 'string' ||
    !/^\d+(\.\d+)?$/.test(amountText)
  ) {
    res
      .status(400)
      .json({ status: 'failed', message: 'A payment reference and amount are required.' });
    return;
  }

  checkouts.set(reference, amountText);
  res.json({
    status: 'success',
    data: { checkout_url: `http://localhost:4001/pay/${reference}` },
  });
});

chapaApp.get('/pay/:reference', (req, res) => {
  const { reference } = req.params;
  const amount = checkouts.get(reference);
  if (amount === undefined) {
    res
      .status(404)
      .type('text')
      .send('Mock checkout not found. Start a new checkout in AKEWTutor.');
    return;
  }

  res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Chapa test checkout</title>
    <style>
      body { margin: 0; padding: 2rem 1rem; background: #f4f7f7; color: #132b2e; font: 1rem/1.5 system-ui, sans-serif; }
      main { box-sizing: border-box; max-width: 32rem; margin: 2rem auto; padding: 1.5rem; background: #fff; border: 1px solid #d6e2e2; border-radius: 0.75rem; }
      h1 { margin: 0 0 1rem; font-size: 1.5rem; }
      dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0.5rem 1rem; }
      dd { margin: 0; overflow-wrap: anywhere; }
    </style>
  </head>
  <body>
    <main>
      <h1>Chapa test checkout</h1>
      <dl>
        <dt>Amount</dt><dd>${amount} ETB</dd>
        <dt>Payment reference</dt><dd><code>${reference}</code></dd>
        <dt>Status</dt><dd>Awaiting test webhook</dd>
      </dl>
    </main>
  </body>
</html>`);
});

smsApp.listen(4002, () => console.log('SMS   -> http://localhost:4002/__test__/messages'));
mailApp.listen(4003, () => console.log('Email -> http://localhost:4003/__test__/emails'));
chapaApp.listen(4001, () => console.log('Chapa -> http://localhost:4001'));
