const supabase = require('../config/auth');

const cadastro = async (req, res) => {
  const { email, senha } = req.body || {};
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof senha !== 'string' || senha.length < 8) {
    return res.status(400).json({ error: 'Informe um email válido e uma senha com pelo menos 8 caracteres.' });
  }

  try {
    const { data, error } = await supabase.auth.admin.createUser({
      email: email.trim().toLowerCase(), password: senha, email_confirm: true
    });
    if (error?.status === 0 || error?.status >= 500) {
      return res.status(503).json({ error: 'Supabase indisponível.' });
    }
    if (error || !data?.user) return res.status(400).json({ error: 'Não foi possível cadastrar o usuário.' });
    return res.status(201).json({ usuario: { id: data.user.id, email: data.user.email } });
  } catch {
    return res.status(500).json({ error: 'Não foi possível cadastrar o usuário.' });
  }
};

const login = async (req, res) => {
  const { email, senha } = req.body || {};
  if (typeof email !== 'string' || typeof senha !== 'string' || !email.trim() || !senha) {
    return res.status(400).json({ error: 'Email e senha são obrigatórios.' });
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(), password: senha
    });
    if (error?.status === 0 || error?.status >= 500) {
      return res.status(503).json({ error: 'Supabase indisponível.' });
    }
    if (error || !data?.session) return res.status(401).json({ error: 'Email ou senha inválidos.' });
    return res.status(200).json({
      access_token: data.session.access_token,
      token_type: data.session.token_type,
      expires_in: data.session.expires_in
    });
  } catch {
    return res.status(500).json({ error: 'Não foi possível fazer login.' });
  }
};

module.exports = { cadastro, login };
