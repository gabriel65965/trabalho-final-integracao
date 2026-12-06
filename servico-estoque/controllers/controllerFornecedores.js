const supabase = require('../config/database');

const getFornecedores = async (req, res) => {
  try {
    const { data, error } = await supabase.from('fornecedores').select('*');

    if (error) return res.status(400).json({ error: error.message });
    return res.status(200).json(data);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

const store = async (req, res) => {
  const { nome, cnpj, email, telefone } = req.body;

  if (typeof nome !== 'string' || !nome.trim() ||
      typeof cnpj !== 'string' || !cnpj.trim()) {
    return res.status(400).json({ error: 'Nome e CNPJ são obrigatórios.' });
  }

  if ((email != null && typeof email !== 'string') ||
      (telefone != null && typeof telefone !== 'string')) {
    return res.status(400).json({ error: 'Email e telefone devem ser textos.' });
  }

  try {
    const { data, error } = await supabase
      .from('fornecedores')
      .insert([{ nome: nome.trim(), cnpj: cnpj.trim(), email, telefone }])
      .select()
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.status(201).json(data);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

const getById = async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('fornecedores')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (error) return res.status(400).json({ error: error.message });
    if (!data) return res.status(404).json({ error: 'Fornecedor não encontrado.' });
    return res.status(200).json(data);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

module.exports = { getFornecedores, store, getById };
