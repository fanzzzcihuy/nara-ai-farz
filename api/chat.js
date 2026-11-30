// Serverless function untuk Vercel
const { chat } = require('../lib/ai');
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const r = await chat(req.body || {});
  res.status(r.status).json(r.json);
};
