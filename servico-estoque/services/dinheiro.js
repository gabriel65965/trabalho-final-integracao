// Dinheiro é inteiro em centavos. A conversão usa o texto decimal, sem multiplicar ponto flutuante.
function paraCentavos(valor) {
  const m = /^(\d{1,8})(?:\.(\d{1,2})0*)?$/.exec(String(valor));
  if (!m) throw new Error('Preço fora do formato numeric(10,2).');
  return Number(BigInt(m[1]) * 100n + BigInt((m[2] || '').padEnd(2, '0')));
}
function paraDecimal(centavos) {
  const texto = String(centavos).padStart(3, '0');
  return `${texto.slice(0, -2)}.${texto.slice(-2)}`;
}
module.exports = { paraCentavos, paraDecimal };
