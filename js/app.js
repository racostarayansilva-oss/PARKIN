/* =========================================================
   PARKIN · Gestão de Estacionamento
   CRUD de veículos (carro e moto) com dados salvos no navegador.
   Automações:
     - API FIPE (parallelum.com.br): marcas e modelos reais
     - Tesseract.js (OCR): lê a placa a partir de uma foto
     - Cálculo automático de tarifa, vaga automática, CSV
   ========================================================= */

const DB_KEY = "parkin.veiculos";
const CFG_KEY = "parkin.config";
const FIPE = "https://parallelum.com.br/fipe/api/v1";
const PLACA_RE = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/; // antiga ABC1234 e Mercosul ABC1D23

const CONFIG_PADRAO = {
  nome: "Meu Estacionamento",
  tolerancia: 10,
  vagasCarro: 30,
  vagasMoto: 15,
  carro: { h1: 12, hx: 5, dia: 50 },
  moto: { h1: 6, hx: 3, dia: 25 },
};

// Marcas usadas se a API estiver fora do ar (modo offline)
const MARCAS_OFFLINE = {
  carros: ["Chevrolet", "Fiat", "Ford", "Honda", "Hyundai", "Jeep", "Nissan", "Peugeot", "Renault", "Toyota", "VW - VolksWagen", "BYD"],
  motos: ["Honda", "Yamaha", "Suzuki", "Kawasaki", "BMW", "Harley-Davidson", "Triumph", "Royal Enfield", "Shineray", "Dafra"],
};

/* ---------------- Estado / armazenamento ---------------- */
let veiculos = carregar(DB_KEY, []);
let config = { ...CONFIG_PADRAO, ...carregar(CFG_KEY, {}) };
let saidaId = null;
let confirmAcao = null;

function carregar(chave, padrao) {
  try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
}
function salvarDB() { localStorage.setItem(DB_KEY, JSON.stringify(veiculos)); }
function salvarCfg() { localStorage.setItem(CFG_KEY, JSON.stringify(config)); }

/* ---------------- Utilitários ---------------- */
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const brl = (v) => (v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dataHora = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const mesmoDia = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function limparPlaca(p) { return String(p || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7); }
function formatarPlaca(p) {
  const c = limparPlaca(p);
  return /^[A-Z]{3}[0-9]{4}$/.test(c) ? `${c.slice(0, 3)}-${c.slice(3)}` : c; // antiga com hífen
}
function toLocalInput(d) {
  const z = new Date(d); z.setMinutes(z.getMinutes() - z.getTimezoneOffset());
  return z.toISOString().slice(0, 16);
}
function duracao(ms) {
  const min = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return d ? `${d}d ${h}h${String(m).padStart(2, "0")}` : `${h}h${String(m).padStart(2, "0")}`;
}

function toast(msg, erro = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("err", erro);
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2800);
}

/* ---------------- Tarifa (automação) ---------------- */
function calcularValor(tipo, entrada, saida = new Date()) {
  const t = config[tipo];
  const minutos = Math.ceil((new Date(saida) - new Date(entrada)) / 60000);
  if (minutos <= config.tolerancia) return 0;
  const horas = Math.ceil(minutos / 60);
  const dias = Math.floor(horas / 24);
  const resto = horas % 24;
  const valorResto = resto === 0 ? 0 : Math.min(t.h1 + (resto - 1) * t.hx, t.dia);
  return dias * t.dia + valorResto;
}

/* ---------------- Vagas ---------------- */
function listaVagas(tipo) {
  const n = tipo === "carro" ? config.vagasCarro : config.vagasMoto;
  const p = tipo === "carro" ? "C" : "M";
  return Array.from({ length: n }, (_, i) => p + String(i + 1).padStart(2, "0"));
}
const noPatio = () => veiculos.filter((v) => !v.saida);
function vagasOcupadas(ignorarId) {
  return new Set(noPatio().filter((v) => v.id !== ignorarId).map((v) => v.vaga));
}
function preencherVagas(tipo, atual, ignorarId) {
  const ocupadas = vagasOcupadas(ignorarId);
  const livres = listaVagas(tipo).filter((v) => !ocupadas.has(v) || v === atual);
  $("#fVaga").innerHTML =
    `<option value="">Automática (${livres[0] || "lotado"})</option>` +
    livres.map((v) => `<option ${v === atual ? "selected" : ""}>${v}</option>`).join("");
}

/* ---------------- API FIPE (automação) ---------------- */
const cacheModelos = {};
let marcasReq = 0;

async function carregarMarcas(tipo, selecionar = "") {
  const req = ++marcasReq;
  const rota = tipo === "carro" ? "carros" : "motos";
  const sel = $("#fMarca");
  sel.innerHTML = `<option value="">Carregando marcas…</option>`;
  let marcas = carregar("parkin.fipe." + rota, null);

  if (!marcas) {
    try {
      const r = await fetch(`${FIPE}/${rota}/marcas`);
      if (!r.ok) throw new Error(r.status);
      marcas = await r.json();
      localStorage.setItem("parkin.fipe." + rota, JSON.stringify(marcas)); // cache p/ economizar requisições
    } catch {
      marcas = MARCAS_OFFLINE[rota].map((nome) => ({ nome, codigo: "" }));
      toast("API FIPE indisponível: usando lista offline", true);
    }
  }
  if (req !== marcasReq) return; // outra chamada mais recente assumiu (troca de tipo / edição)

  sel.innerHTML = `<option value="">Selecione a marca</option>` +
    marcas.map((m) => `<option value="${esc(m.nome)}" data-cod="${m.codigo}">${esc(m.nome)}</option>`).join("");
  if (selecionar) {
    if (![...sel.options].some((o) => o.value === selecionar)) sel.insertAdjacentHTML("beforeend", `<option>${esc(selecionar)}</option>`);
    sel.value = selecionar;
  }
}

async function carregarModelos() {
  const tipo = currentTipo();
  const opt = $("#fMarca").selectedOptions[0];
  const cod = opt?.dataset.cod;
  const input = $("#fModelo");
  const dl = $("#dlModelos");
  dl.innerHTML = "";
  if (!opt || !opt.value) { input.placeholder = "Escolha a marca primeiro"; return; }
  if (!cod) { input.placeholder = "Digite o modelo"; return; }

  input.placeholder = "Carregando modelos da FIPE…";
  const chave = `${tipo}-${cod}`;
  try {
    if (!cacheModelos[chave]) {
      const rota = tipo === "carro" ? "carros" : "motos";
      const r = await fetch(`${FIPE}/${rota}/marcas/${cod}/modelos`);
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      // nomes FIPE são longos: reduz para "modelo + versão curta" e remove repetidos
      cacheModelos[chave] = [...new Set(j.modelos.map((m) => m.nome.split(" ").slice(0, 3).join(" ")))].sort();
    }
    dl.innerHTML = cacheModelos[chave].map((m) => `<option value="${esc(m)}">`).join("");
    input.placeholder = `${cacheModelos[chave].length} modelos · digite para filtrar`;
  } catch {
    input.placeholder = "Digite o modelo";
  }
}

const currentTipo = () => document.querySelector('input[name="tipo"]:checked').value;

/* ---------------- Foto do veículo · API Wikimedia Commons (automação) ---------------- */
const FOTO_KEY = "parkin.fotos.v3"; // v3: descarta links salvos com tamanho de miniatura inválido
const COMMONS = "https://commons.wikimedia.org/w/api.php";
let fotosCache = carregar(FOTO_KEY, {});
const fotosPendentes = {};
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// Ilustração usada enquanto carrega ou quando não há foto
const svgUri = (s) => "data:image/svg+xml," + encodeURIComponent(s);
const SILHUETA = {
  carro: svgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#1b1b1b"/><path d="M22 66 L32 46 Q36 38 46 38 L98 38 Q108 38 116 46 L126 55 L136 57 Q144 59 144 67 L144 72 L16 72 L16 69 Q16 66 22 66Z" fill="#ffc800"/><path d="M48 44 L60 44 L60 55 L38 55 Q42 46 48 44Z M66 44 L96 44 Q104 44 110 55 L66 55Z" fill="#1b1b1b"/><circle cx="46" cy="72" r="11" fill="#0a0a0a" stroke="#ffc800" stroke-width="4"/><circle cx="114" cy="72" r="11" fill="#0a0a0a" stroke="#ffc800" stroke-width="4"/></svg>`),
  moto: svgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#1b1b1b"/><circle cx="42" cy="68" r="17" fill="none" stroke="#ffc800" stroke-width="5"/><circle cx="120" cy="68" r="17" fill="none" stroke="#ffc800" stroke-width="5"/><path d="M42 68 L66 48 L96 48 L108 38 L116 38 L120 68" fill="none" stroke="#ffc800" stroke-width="5" stroke-linejoin="round"/><path d="M60 50 Q70 36 90 42 L96 48 Z" fill="#ffc800"/><path d="M104 30 L118 30" stroke="#ffc800" stroke-width="5" stroke-linecap="round"/></svg>`),
};

// "VW - VolksWagen" + "Polo Track 1.0"  ->  ["Volkswagen Polo Track", "Volkswagen Polo"]
function termosFoto(marca, modelo) {
  const m = (marca || "").split(" - ").pop().trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const toks = (modelo || "").replace(/[()/]/g, " ").split(/\s+/)
    .filter((t) => t && !/^\d+[.,]\d+/.test(t) && !/^\d+V$/i.test(t) && !/^(flex|aut\.?|mec\.?|tb|turbo|tsi|cvt)$/i.test(t));
  if (!toks.length) return []; // sem modelo não buscamos: a foto da marca seria enganosa
  return [...new Set([`${m} ${toks.slice(0, 2).join(" ")}`, `${m} ${toks[0]}`].map((s) => s.trim()))];
}

// Fila: uma consulta por vez, para não sobrecarregar a API pública
let filaFotos = Promise.resolve();
function enfileirar(fn) {
  const p = filaFotos.then(fn);
  filaFotos = p.catch(() => {}).then(() => dormir(300));
  return p;
}

// Dá nota a cada imagem: queremos o veículo inteiro, não detalhe de peça ou interior
const FOTO_RUIM = /brake|freio|engine|motor\b|interior|dashboard|painel|cockpit|seat|banco|wheel|roda|rim|logo|emblem|badge|light|farol|lanterna|detail|detalhe|tail|exhaust|escape|meter|speedo|console|steering|volante|trunk|porta-malas|key|chave/i;
function notaFoto(p, q) {
  const titulo = p.title.toLowerCase();
  const { width: w = 0, height: h = 0 } = p.imageinfo[0];
  let nota = 10 - p.index; // ordem de relevância da própria busca
  q.toLowerCase().split(" ").forEach((t) => { if (titulo.includes(t)) nota += 4; });
  if (FOTO_RUIM.test(titulo)) nota -= 20;
  if (w / h >= 1.2) nota += 4;   // foto horizontal costuma mostrar o veículo inteiro
  if (w < 500) nota -= 6;        // muito pequena
  return nota;
}

async function buscarCommons(q) {
  const url = `${COMMONS}?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=12` +
    `&gsrsearch=${encodeURIComponent(q)}&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=480`;
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const j = await (await fetch(url)).json();
    if (j.error) {
      if (/busy|ratelimit/i.test(j.error.code)) { await dormir(1500 * (tentativa + 1)); continue; }
      return null;
    }
    const melhor = Object.values(j.query?.pages || {})
      .filter((p) => /jpeg|png|webp/.test(p.imageinfo?.[0]?.mime || ""))
      .map((p) => ({ url: p.imageinfo[0].thumburl, nota: notaFoto(p, q) }))
      .sort((a, b) => b.nota - a.nota)[0];
    return melhor && melhor.nota > 0 ? melhor.url : null;
  }
  throw new Error("API ocupada"); // não grava no cache: tenta de novo depois
}

function fotoEmCache(marca, modelo) {
  const q = termosFoto(marca, modelo)[0];
  return q ? fotosCache[q.toLowerCase()] : undefined;
}

// 1ª fonte: foto principal do artigo da Wikipédia (busca direta pelo título, sem motor de busca)
async function buscarWikipedia(q, token, falhas) {
  for (const lang of ["pt", "en"]) {
    try {
      const r = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(q.replace(/ /g, "_"))}`);
      if (r.status === 429 || r.status >= 500) { falhas.n++; continue; }
      if (!r.ok) continue;
      const d = await r.json();
      // aceita só se o artigo é mesmo do modelo (evita "Lista de automóveis da Honda", por ex.)
      if (d.type === "standard" && d.thumbnail?.source && d.title.toLowerCase().includes(token)) {
        // Wikimedia só aceita tamanhos padrão de miniatura (250, 330, 500, 960…); 500px tem boa qualidade
        return d.thumbnail.source.replace(/\/\d+px-/, "/500px-");
      }
    } catch { falhas.n++; }
  }
  return null;
}

function obterFoto(marca, modelo) {
  const qs = termosFoto(marca, modelo);
  if (!qs.length) return Promise.resolve(null);
  const chave = qs[0].toLowerCase();
  if (chave in fotosCache) return Promise.resolve(fotosCache[chave]);
  if (fotosPendentes[chave]) return fotosPendentes[chave];
  const token = qs[qs.length - 1].split(" ").pop().toLowerCase(); // ex.: "pcx", "onix"
  return (fotosPendentes[chave] = enfileirar(async () => {
    const falhas = { n: 0 };
    let url = null;
    for (const q of qs) if ((url = await buscarWikipedia(q, token, falhas))) break;   // 1ª: Wikipédia
    if (!url) {
      try { for (const q of qs) if ((url = await buscarCommons(q))) break; }          // 2ª: Wikimedia Commons
      catch (e) { falhas.n++; }
    }
    if (!url && falhas.n) throw new Error("API ocupada"); // não grava "sem foto": tenta de novo depois
    fotosCache[chave] = url;
    localStorage.setItem(FOTO_KEY, JSON.stringify(fotosCache));
    return url;
  }).catch(() => undefined).finally(() => delete fotosPendentes[chave])); // undefined = erro temporário
}

// <img> que começa com a ilustração e troca pela foto real quando ela chega
function imgVeiculo(v, cls = "thumb") {
  const cache = fotoEmCache(v.marca, v.modelo);
  return `<img class="${cls}${cache ? " real" : ""}" src="${cache || SILHUETA[v.tipo]}" alt="${esc(v.modelo || v.tipo)}"
    data-tipo="${v.tipo}" data-marca="${esc(v.marca)}" data-modelo="${esc(v.modelo)}" ${cache === undefined ? "data-buscar" : ""}
    onerror="fotoFalhou(this)">`;
}

// Se a foto não carregar: mostra a ilustração e tira o link do cache (será buscado de novo depois)
function fotoFalhou(img) {
  if (!img.classList.contains("real")) return;
  img.classList.remove("real");
  img.src = SILHUETA[img.dataset.tipo || currentTipo()];
  const q = termosFoto(img.dataset.marca, img.dataset.modelo)[0];
  if (q) { delete fotosCache[q.toLowerCase()]; localStorage.setItem(FOTO_KEY, JSON.stringify(fotosCache)); }
}

function hidratarFotos(raiz = document) {
  raiz.querySelectorAll("img[data-buscar]").forEach((img) => {
    img.removeAttribute("data-buscar");
    obterFoto(img.dataset.marca, img.dataset.modelo).then((url) => {
      if (!url) return;
      img.src = url;
      img.classList.add("real");
    });
  });
}

// Prévia da foto no formulário de entrada
let previewReq = 0;
async function atualizarPreviewFoto() {
  const req = ++previewReq;
  const tipo = currentTipo();
  const marca = $("#fMarca").value;
  const modelo = $("#fModelo").value.trim();
  const img = $("#fotoImg");
  const legenda = $("#fotoLegenda");
  img.classList.remove("real");
  img.src = SILHUETA[tipo];
  Object.assign(img.dataset, { tipo, marca, modelo });
  img.onerror = () => fotoFalhou(img);
  if (!termosFoto(marca, modelo).length) {
    legenda.innerHTML = "Escolha a marca e o modelo para ver a foto do veículo.";
    return;
  }
  legenda.innerHTML = `<span class="spin"></span> Buscando foto de <b>${esc(termosFoto(marca, modelo)[0])}</b>…`;
  const url = await obterFoto(marca, modelo);
  if (req !== previewReq) return; // usuário mudou o modelo nesse meio-tempo
  if (url) {
    img.src = url;
    img.classList.add("real");
    legenda.innerHTML = `<b>${esc(termosFoto(marca, modelo)[0])}</b><span class="sub">Foto ilustrativa · Wikipédia / Wikimedia Commons</span>`;
  } else if (url === undefined) {
    legenda.innerHTML = `A API de fotos está ocupada agora.
      <button type="button" class="link" onclick="atualizarPreviewFoto()">Tentar de novo ↻</button>`;
  } else {
    legenda.innerHTML = `Nenhuma foto encontrada para <b>${esc(modelo)}</b>.<span class="sub">Exibindo ilustração padrão.</span>`;
  }
}

/* ---------------- OCR de placa (automação) ---------------- */
const PARA_LETRA = { 0: "O", 1: "I", 2: "Z", 4: "A", 5: "S", 6: "G", 8: "B", 7: "T" };
const PARA_NUM = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", G: "6", B: "8", T: "7", A: "4" };

function extrairPlaca(texto) {
  const limpo = texto.toUpperCase().replace(/[^A-Z0-9]/g, "");
  let melhor = null;
  for (let i = 0; i + 7 <= limpo.length; i++) {
    const s = limpo.slice(i, i + 7).split("");
    let correcoes = 0;
    const fix = (idx, mapa, teste) => {
      if (!teste.test(s[idx]) && mapa[s[idx]]) { s[idx] = mapa[s[idx]]; correcoes++; }
    };
    [0, 1, 2].forEach((k) => fix(k, PARA_LETRA, /[A-Z]/));
    [3, 5, 6].forEach((k) => fix(k, PARA_NUM, /[0-9]/));
    const cand = s.join("");
    if (PLACA_RE.test(cand) && (!melhor || correcoes < melhor.c)) melhor = { p: cand, c: correcoes };
  }
  return melhor?.p || null;
}

async function lerPlacaFoto(arquivo) {
  if (!window.Tesseract) return toast("OCR indisponível (sem internet?)", true);
  const btn = $(".btn-ocr");
  btn.classList.add("loading");
  btn.firstChild.textContent = "⏳ Lendo… ";
  try {
    const worker = await Tesseract.createWorker("eng");
    await worker.setParameters({ tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789- " });
    const { data } = await worker.recognize(arquivo);
    await worker.terminate();
    const placa = extrairPlaca(data.text);
    if (placa) {
      $("#fPlaca").value = formatarPlaca(placa);
      validarPlacaCampo();
      toast(`Placa reconhecida: ${formatarPlaca(placa)}`);
    } else {
      toast("Não foi possível ler a placa. Tente uma foto mais próxima.", true);
    }
  } catch (e) {
    console.error(e);
    toast("Erro ao processar a imagem", true);
  } finally {
    btn.classList.remove("loading");
    btn.firstChild.textContent = "📷 Ler por foto ";
  }
}

/* ---------------- Navegação ---------------- */
function irPara(view) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  if (view === "entrada" && !$("#fId").value) novoFormulario();
  if (view === "config") preencherConfig();
  renderTudo();
  window.scrollTo({ top: 0 });
  history.replaceState(null, "", view === "painel" ? location.pathname : "#" + view); // link direto: …/#patio
}

/* ---------------- CREATE / UPDATE ---------------- */
function novoFormulario() {
  $("#formVeiculo").reset();
  $("#fId").value = "";
  $("#fEntrada").value = toLocalInput(new Date());
  $("#formTitulo").textContent = "Nova entrada";
  $("#formSub").textContent = "Registre o veículo que está entrando no estacionamento.";
  $("#btnSalvar").textContent = "Registrar entrada";
  $("#placaHint").className = "hint";
  $("#placaHint").textContent = "Aceita padrão antigo (ABC-1234) e Mercosul (ABC1D23).";
  preencherVagas("carro");
  carregarMarcas("carro").then(carregarModelos);
  atualizarPreviewFoto();
}

async function editar(id) {
  const v = veiculos.find((x) => x.id === id);
  if (!v) return;
  irPara("entrada");
  $("#fId").value = v.id;
  $(`input[name="tipo"][value="${v.tipo}"]`).checked = true;
  $("#fPlaca").value = formatarPlaca(v.placa);
  $("#fCor").value = v.cor;
  $("#fEntrada").value = toLocalInput(v.entrada);
  $("#fCliente").value = v.cliente || "";
  $("#fObs").value = v.obs || "";
  $("#fModelo").value = v.modelo || "";
  $("#formTitulo").textContent = "Editar veículo";
  $("#formSub").textContent = `Alterando o registro da placa ${formatarPlaca(v.placa)}.`;
  $("#btnSalvar").textContent = "Salvar alterações";
  preencherVagas(v.tipo, v.vaga, v.id);
  await carregarMarcas(v.tipo, v.marca);
  carregarModelos();
  validarPlacaCampo();
  atualizarPreviewFoto();
}

function validarPlacaCampo() {
  const p = limparPlaca($("#fPlaca").value);
  const hint = $("#placaHint");
  if (!p) { hint.className = "hint"; hint.textContent = "Aceita padrão antigo (ABC-1234) e Mercosul (ABC1D23)."; return false; }
  if (PLACA_RE.test(p)) {
    const mercosul = /[A-Z]/.test(p[4]);
    hint.className = "hint ok";
    hint.textContent = `✓ Placa válida · padrão ${mercosul ? "Mercosul" : "antigo"}`;
    return true;
  }
  hint.className = "hint err";
  hint.textContent = "✗ Formato inválido";
  return false;
}

function salvarVeiculo(e) {
  e.preventDefault();
  const id = $("#fId").value;
  const placa = limparPlaca($("#fPlaca").value);
  const tipo = currentTipo();

  if (!PLACA_RE.test(placa)) return toast("Placa inválida", true);
  if (noPatio().some((v) => v.placa === placa && v.id !== id)) return toast("Esta placa já está no pátio", true);

  let vaga = $("#fVaga").value;
  if (!vaga) {
    const ocupadas = vagasOcupadas(id);
    vaga = listaVagas(tipo).find((v) => !ocupadas.has(v));
    if (!vaga) return toast(`Não há vagas livres para ${tipo === "carro" ? "carros" : "motos"}`, true);
  }

  const dados = {
    placa, tipo, vaga,
    marca: $("#fMarca").value,
    modelo: $("#fModelo").value.trim(),
    cor: $("#fCor").value,
    cliente: $("#fCliente").value.trim(),
    obs: $("#fObs").value.trim(),
    entrada: new Date($("#fEntrada").value || Date.now()).toISOString(),
  };

  if (id) {
    Object.assign(veiculos.find((v) => v.id === id), dados);
    toast("Registro atualizado ✓");
  } else {
    veiculos.push({ id: uid(), ...dados, saida: null, valor: null, pagamento: null });
    toast(`Entrada registrada · vaga ${vaga}`);
  }
  salvarDB();
  $("#fId").value = "";
  irPara("patio");
}

/* ---------------- SAÍDA ---------------- */
function abrirSaida(id) {
  const v = veiculos.find((x) => x.id === id);
  if (!v) return;
  saidaId = id;
  const agora = new Date();
  const valor = calcularValor(v.tipo, v.entrada, agora);
  $("#ticket").innerHTML = `
    ${imgVeiculo(v, "t-img")}
    <div class="t-row"><span>${esc(config.nome)}</span><span>PARKIN</span></div>
    <div class="t-row"><span>Placa</span><span class="plate">${formatarPlaca(v.placa)}</span></div>
    <div class="t-row"><span>Veículo</span><span>${esc([v.marca, v.modelo].filter(Boolean).join(" ") || "—")} · ${esc(v.cor)}</span></div>
    <div class="t-row"><span>Tipo / vaga</span><span>${v.tipo === "carro" ? "Carro" : "Moto"} · ${v.vaga}</span></div>
    <div class="t-row"><span>Entrada</span><span class="time">${dataHora(v.entrada)}</span></div>
    <div class="t-row"><span>Saída</span><span class="time">${dataHora(agora)}</span></div>
    <div class="t-row"><span>Permanência</span><span class="time">${duracao(agora - new Date(v.entrada))}</span></div>
    <div class="t-row t-total"><span>Total</span><span>${brl(valor)}</span></div>`;
  hidratarFotos($("#ticket"));
  $("#modalSaida").classList.add("open");
}

function confirmarSaida() {
  const v = veiculos.find((x) => x.id === saidaId);
  if (!v) return;
  const agora = new Date();
  v.saida = agora.toISOString();
  v.valor = calcularValor(v.tipo, v.entrada, agora);
  v.pagamento = document.querySelector('input[name="pag"]:checked').value;
  salvarDB();
  fecharModais();
  toast(`Saída registrada · ${brl(v.valor)}`);
  renderTudo();
}

/* ---------------- DELETE ---------------- */
function excluir(id) {
  const v = veiculos.find((x) => x.id === id);
  if (!v) return;
  $("#confirmTitulo").textContent = "Excluir registro?";
  $("#confirmTexto").textContent = `O registro da placa ${formatarPlaca(v.placa)} será apagado permanentemente.`;
  $("#btnConfirmOk").textContent = "Excluir";
  confirmAcao = () => {
    veiculos = veiculos.filter((x) => x.id !== id);
    salvarDB();
    toast("Registro excluído");
    renderTudo();
  };
  $("#modalConfirm").classList.add("open");
}

function fecharModais() { $$(".modal").forEach((m) => m.classList.remove("open")); }

/* ---------------- READ (renderização) ---------------- */
function renderTudo() {
  renderPainel();
  renderPatio();
  renderHistorico();
  $("#badgePatio").textContent = noPatio().length;
  $("#empresaNome").textContent = config.nome;
}

function renderPainel() {
  const patio = noPatio();
  const carros = patio.filter((v) => v.tipo === "carro");
  const motos = patio.filter((v) => v.tipo === "moto");
  const total = config.vagasCarro + config.vagasMoto;
  const hoje = veiculos.filter((v) => v.saida && mesmoDia(v.saida, new Date()));

  $("#kTotal").textContent = patio.length;
  $("#kOcupacao").textContent = `${Math.round((patio.length / total) * 100)}% de ocupação · ${total - patio.length} livres`;
  $("#kCarros").textContent = carros.length;
  $("#kMotos").textContent = motos.length;
  $("#kCarrosVagas").textContent = `${carros.length} de ${config.vagasCarro} vagas`;
  $("#kMotosVagas").textContent = `${motos.length} de ${config.vagasMoto} vagas`;
  $("#barCarros").style.width = Math.min(100, (carros.length / config.vagasCarro) * 100) + "%";
  $("#barMotos").style.width = Math.min(100, (motos.length / config.vagasMoto) * 100) + "%";
  $("#kFat").textContent = brl(hoje.reduce((s, v) => s + v.valor, 0));
  $("#kSaidas").textContent = `${hoje.length} saída${hoje.length === 1 ? "" : "s"} hoje`;

  // Feed de movimentações
  const eventos = [];
  veiculos.forEach((v) => {
    eventos.push({ t: v.entrada, tipo: "in", v });
    if (v.saida) eventos.push({ t: v.saida, tipo: "out", v });
  });
  eventos.sort((a, b) => new Date(b.t) - new Date(a.t));
  $("#feed").innerHTML = eventos.slice(0, 7).map((e) => `
    <li>
      <span class="dot ${e.tipo}">${e.tipo === "in" ? "↘" : "↗"}</span>
      <span class="plate">${formatarPlaca(e.v.placa)}</span>
      <span>${e.tipo === "in" ? "entrou" : `saiu · <b class="money">${brl(e.v.valor)}</b>`}</span>
      <span class="when">${mesmoDia(e.t, new Date()) ? hora(e.t) : dataHora(e.t)}</span>
    </li>`).join("") || `<li class="empty-feed">Sem movimentações ainda.</li>`;

  // Mapa de vagas
  const porVaga = Object.fromEntries(patio.map((v) => [v.vaga, v]));
  const spots = (tipo) => listaVagas(tipo).map((vg) => {
    const v = porVaga[vg];
    return v
      ? `<div class="spot busy" title="${formatarPlaca(v.placa)} · ${esc(v.modelo || v.marca || "")}">${vg}</div>`
      : `<div class="spot">${vg}</div>`;
  }).join("");
  $("#spotsCarro").innerHTML = spots("carro");
  $("#spotsMoto").innerHTML = spots("moto");
}

function renderPatio() {
  const busca = $("#buscaPatio").value.toLowerCase();
  const tipo = $("#filtroTipoPatio").value;
  const lista = noPatio()
    .filter((v) => !tipo || v.tipo === tipo)
    .filter((v) => !busca || [v.placa, v.marca, v.modelo, v.cliente, v.vaga].join(" ").toLowerCase().includes(busca))
    .sort((a, b) => new Date(b.entrada) - new Date(a.entrada));

  $("#tbPatio").innerHTML = lista.map((v) => `
    <tr>
      <td><span class="plate">${formatarPlaca(v.placa)}</span></td>
      <td><span class="tag tag-${v.tipo}">${v.tipo === "carro" ? "🚗 Carro" : "🏍️ Moto"}</span></td>
      <td><div class="veic">${imgVeiculo(v)}<div>${esc([v.marca, v.modelo].filter(Boolean).join(" ") || "—")}<span class="sub">${esc(v.cor)}${v.cliente ? " · " + esc(v.cliente) : ""}</span></div></div></td>
      <td><b>${v.vaga}</b></td>
      <td class="time">${dataHora(v.entrada)}</td>
      <td class="time">${duracao(Date.now() - new Date(v.entrada))}</td>
      <td class="money">${brl(calcularValor(v.tipo, v.entrada))}</td>
      <td><div class="actions">
        <button class="btn btn-ghost btn-sm" data-edit="${v.id}">Editar</button>
        <button class="btn btn-danger btn-sm" data-del="${v.id}">Excluir</button>
        <button class="btn btn-primary btn-sm" data-out="${v.id}">Saída</button>
      </div></td>
    </tr>`).join("");
  $("#emptyPatio").classList.toggle("show", lista.length === 0);
  hidratarFotos($("#tbPatio"));
}

function historicoFiltrado() {
  const busca = limparPlaca($("#buscaHist").value);
  const dia = $("#filtroData").value;
  return veiculos
    .filter((v) => v.saida)
    .filter((v) => !busca || v.placa.includes(busca))
    .filter((v) => !dia || toLocalInput(v.saida).slice(0, 10) === dia)
    .sort((a, b) => new Date(b.saida) - new Date(a.saida));
}

function renderHistorico() {
  const lista = historicoFiltrado();
  $("#tbHist").innerHTML = lista.map((v) => `
    <tr>
      <td><span class="plate">${formatarPlaca(v.placa)}</span></td>
      <td><span class="tag tag-${v.tipo}">${v.tipo === "carro" ? "🚗 Carro" : "🏍️ Moto"}</span></td>
      <td><div class="veic">${imgVeiculo(v)}<div>${esc([v.marca, v.modelo].filter(Boolean).join(" ") || "—")}<span class="sub">${esc(v.cor)} · vaga ${v.vaga}</span></div></div></td>
      <td class="time">${dataHora(v.entrada)}</td>
      <td class="time">${dataHora(v.saida)}</td>
      <td class="time">${duracao(new Date(v.saida) - new Date(v.entrada))}</td>
      <td>${esc(v.pagamento || "—")}</td>
      <td class="money">${brl(v.valor)}</td>
      <td><div class="actions"><button class="btn btn-danger btn-sm" data-del="${v.id}">Excluir</button></div></td>
    </tr>`).join("");
  $("#emptyHist").classList.toggle("show", lista.length === 0);
  hidratarFotos($("#tbHist"));
  const soma = lista.reduce((s, v) => s + v.valor, 0);
  $("#histTotal").innerHTML = lista.length ? `${lista.length} registro(s) · Total: <b>${brl(soma)}</b>` : "";
}

/* ---------------- Exportar CSV ---------------- */
function exportarCSV() {
  const lista = historicoFiltrado();
  if (!lista.length) return toast("Nada para exportar", true);
  const cab = ["Placa", "Tipo", "Marca", "Modelo", "Cor", "Vaga", "Cliente", "Entrada", "Saida", "Permanencia", "Pagamento", "Valor"];
  const linhas = lista.map((v) => [
    formatarPlaca(v.placa), v.tipo, v.marca, v.modelo, v.cor, v.vaga, v.cliente,
    new Date(v.entrada).toLocaleString("pt-BR"), new Date(v.saida).toLocaleString("pt-BR"),
    duracao(new Date(v.saida) - new Date(v.entrada)), v.pagamento, v.valor.toFixed(2).replace(".", ","),
  ].map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";"));
  const blob = new Blob(["\uFEFF" + [cab.join(";"), ...linhas].join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `parkin-historico-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast("CSV exportado ✓");
}

/* ---------------- Configurações ---------------- */
function preencherConfig() {
  $("#cNome").value = config.nome;
  $("#cTol").value = config.tolerancia;
  $("#cVagasCarro").value = config.vagasCarro;
  $("#cVagasMoto").value = config.vagasMoto;
  $("#cCarroH1").value = config.carro.h1;
  $("#cCarroHx").value = config.carro.hx;
  $("#cCarroDia").value = config.carro.dia;
  $("#cMotoH1").value = config.moto.h1;
  $("#cMotoHx").value = config.moto.hx;
  $("#cMotoDia").value = config.moto.dia;
}

function salvarConfig(e) {
  e.preventDefault();
  const n = (id) => Math.max(0, parseFloat($(id).value) || 0);
  config = {
    nome: $("#cNome").value.trim() || CONFIG_PADRAO.nome,
    tolerancia: n("#cTol"),
    vagasCarro: Math.max(1, Math.round(n("#cVagasCarro"))),
    vagasMoto: Math.max(1, Math.round(n("#cVagasMoto"))),
    carro: { h1: n("#cCarroH1"), hx: n("#cCarroHx"), dia: n("#cCarroDia") },
    moto: { h1: n("#cMotoH1"), hx: n("#cMotoHx"), dia: n("#cMotoDia") },
  };
  salvarCfg();
  renderTudo();
  toast("Configurações salvas ✓");
}

/* ---------------- Dados de demonstração ---------------- */
function carregarDemo() {
  const agora = Date.now();
  const min = (m) => new Date(agora - m * 60000).toISOString();
  const amostra = [
    ["RIO2A18", "carro", "Fiat", "Pulse Drive 1.0", "Branco", 35],
    ["BRA0S17", "carro", "VW - VolksWagen", "Polo Track 1.0", "Prata", 82],
    ["QWE4F21", "moto", "Honda", "CG 160 Fan", "Vermelho", 20],
    ["KXT9087", "carro", "Chevrolet", "Onix LT 1.0", "Preto", 190],
    ["MTO3B45", "moto", "Yamaha", "Fazer FZ25 250", "Azul", 55],
    ["GHJ5E66", "carro", "Toyota", "Corolla XEi 2.0", "Cinza", 260],
    ["PLM7C30", "carro", "Hyundai", "HB20 Comfort 1.0", "Branco", 8],
    ["DFG2H09", "moto", "Honda", "Biz 125", "Preto", 140],
  ];
  const historico = [
    ["ABC1D23", "carro", "Renault", "Kwid Zen 1.0", "Branco", 300, 180, "Pix"],
    ["XYZ9876", "carro", "Jeep", "Renegade 1.3", "Verde", 420, 330, "Cartão"],
    ["MOT1A11", "moto", "Honda", "PCX 160", "Prata", 260, 200, "Dinheiro"],
    ["FHU4G56", "carro", "Ford", "Ranger XLS 2.2", "Preto", 500, 230, "Pix"],
    ["JKL3M80", "moto", "Suzuki", "Burgman 125", "Cinza", 160, 95, "Pix"],
    ["NBV6P02", "carro", "Nissan", "Kicks Sense 1.6", "Vermelho", 1500, 1380, "Cartão"],
  ];
  const ocupadas = { carro: 0, moto: 0 };
  const proxVaga = (t) => listaVagas(t)[ocupadas[t]++];

  veiculos = [
    ...amostra.map(([placa, tipo, marca, modelo, cor, m]) => ({
      id: uid(), placa, tipo, marca, modelo, cor, vaga: proxVaga(tipo), cliente: "", obs: "",
      entrada: min(m), saida: null, valor: null, pagamento: null,
    })),
    ...historico.map(([placa, tipo, marca, modelo, cor, mIn, mOut, pagamento], i) => ({
      id: uid(), placa, tipo, marca, modelo, cor, vaga: listaVagas(tipo)[i + 10] || listaVagas(tipo)[0], cliente: "", obs: "",
      entrada: min(mIn), saida: min(mOut), valor: calcularValor(tipo, min(mIn), min(mOut)), pagamento,
    })),
  ];
  salvarDB();
  renderTudo();
  toast("Dados de demonstração carregados ✓");
}

function limparTudo() {
  $("#confirmTitulo").textContent = "Apagar todos os dados?";
  $("#confirmTexto").textContent = "Todos os veículos e o histórico serão removidos deste navegador.";
  $("#btnConfirmOk").textContent = "Apagar tudo";
  confirmAcao = () => { veiculos = []; salvarDB(); renderTudo(); toast("Dados apagados"); };
  $("#modalConfirm").classList.add("open");
}

/* ---------------- Relógio ---------------- */
function relogio() {
  const d = new Date();
  $("#relogio").textContent = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const txt = d.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  $("#data").textContent = txt.charAt(0).toUpperCase() + txt.slice(1);
}

/* ---------------- Eventos ---------------- */
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-view],[data-goto],[data-edit],[data-del],[data-out],[data-close]");
  if (!t) {
    if (e.target.classList.contains("modal")) fecharModais();
    return;
  }
  if (t.dataset.view || t.dataset.goto) { $("#fId").value = ""; irPara(t.dataset.view || t.dataset.goto); }
  else if (t.dataset.edit) editar(t.dataset.edit);
  else if (t.dataset.del) excluir(t.dataset.del);
  else if (t.dataset.out) abrirSaida(t.dataset.out);
  else if (t.hasAttribute("data-close")) fecharModais();
});

$$('input[name="tipo"]').forEach((r) => r.addEventListener("change", () => {
  const tipo = currentTipo();
  $("#fModelo").value = "";
  preencherVagas(tipo, null, $("#fId").value);
  carregarMarcas(tipo).then(carregarModelos);
  atualizarPreviewFoto();
}));
$("#fMarca").addEventListener("change", () => { $("#fModelo").value = ""; carregarModelos(); atualizarPreviewFoto(); });
$("#fModelo").addEventListener("change", atualizarPreviewFoto);
$("#fPlaca").addEventListener("input", (e) => {
  const c = limparPlaca(e.target.value);
  e.target.value = /^[A-Z]{3}[0-9]{4}$/.test(c) ? formatarPlaca(c) : c;
  validarPlacaCampo();
});
$("#fFoto").addEventListener("change", (e) => {
  if (e.target.files[0]) lerPlacaFoto(e.target.files[0]);
  e.target.value = "";
});
$("#formVeiculo").addEventListener("submit", salvarVeiculo);
$("#btnCancelar").addEventListener("click", () => { $("#fId").value = ""; irPara("patio"); });
$("#btnConfirmarSaida").addEventListener("click", confirmarSaida);
$("#btnConfirmOk").addEventListener("click", () => { confirmAcao?.(); confirmAcao = null; fecharModais(); });
$("#buscaPatio").addEventListener("input", renderPatio);
$("#filtroTipoPatio").addEventListener("change", renderPatio);
$("#buscaHist").addEventListener("input", renderHistorico);
$("#filtroData").addEventListener("change", renderHistorico);
$("#btnCSV").addEventListener("click", exportarCSV);
$("#formConfig").addEventListener("submit", salvarConfig);
$("#btnDemo").addEventListener("click", carregarDemo);
$("#btnLimpar").addEventListener("click", limparTudo);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") fecharModais(); });

/* ---------------- Inicialização ---------------- */
relogio();
setInterval(relogio, 1000 * 15);
setInterval(() => { renderPatio(); renderPainel(); }, 1000 * 30); // atualiza tempo e valor
if (!localStorage.getItem(DB_KEY)) carregarDemo(); // 1ª abertura já vem com exemplos
const VIEWS = ["painel", "entrada", "patio", "historico", "config"];
const abrirDoLink = () => { const v = location.hash.slice(1); if (VIEWS.includes(v)) irPara(v); };
window.addEventListener("hashchange", abrirDoLink);
if (VIEWS.includes(location.hash.slice(1))) abrirDoLink(); else renderTudo();
