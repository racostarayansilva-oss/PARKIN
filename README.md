# PARKIN · Gestão de Estacionamento

Sistema web para empresas de estacionamento registrarem a **entrada e a saída de carros e motos**.
Sem login e sem cadastro de conta: abriu, usou.

🔗 **Acesse online:** https://racostarayansilva-oss.github.io/PARKIN/

## Como abrir

Dê dois cliques em `index.html` (Chrome ou Edge). Não precisa instalar nada.
Na primeira abertura o sistema já carrega **dados de demonstração**.

> As APIs (FIPE e OCR) precisam de internet. Sem internet o sistema continua funcionando com a lista de marcas offline e digitação manual da placa.

## CRUD

| Operação | Onde |
|---|---|
| **Create** | *Nova entrada*: placa, tipo (carro/moto), marca, modelo, cor, vaga, cliente, observações |
| **Read** | *Painel*, *Pátio* (com busca e filtro) e *Histórico* (busca por placa e data) |
| **Update** | Botão **Editar** no Pátio, e **Saída** (finaliza o registro com valor e pagamento) |
| **Delete** | Botão **Excluir** no Pátio e no Histórico (com confirmação) |

Os dados ficam salvos no próprio navegador (`localStorage`).

## APIs e automações

1. **API FIPE** (`https://parallelum.com.br/fipe/api/v1`): gratuita, sem chave. Ao escolher *Carro* ou *Moto*, as **marcas reais** são carregadas; ao escolher a marca, os **modelos** aparecem como sugestão. Limite de cerca de 500 requisições por dia, por isso as marcas ficam em cache.
2. **Foto do veículo, pela API da Wikipédia e do Wikimedia Commons**: gratuita e sem chave. Ao informar marca e modelo, aparece a foto do veículo no formulário, no Pátio, no Histórico e no comprovante de saída. Primeiro o sistema busca a foto principal do artigo da Wikipédia; se não achar, procura no Wikimedia Commons, preferindo fotos do veículo inteiro a fotos de peças. Cada modelo é consultado uma vez e fica em cache. Sem foto, aparece um desenho de carro ou moto.
3. **Leitura de placa por foto (OCR)** com [Tesseract.js](https://tesseract.projectnaptha.com/): o botão **📷 Ler por foto** lê a placa da imagem (no celular abre a câmera) e corrige erros comuns de leitura (O↔0, I↔1, B↔8…).
4. **Validação de placa**: reconhece o padrão antigo (ABC-1234) e o Mercosul (ABC1D23).
5. **Cálculo automático da tarifa**: tolerância grátis, 1ª hora, hora adicional e teto de diária, com valores diferentes para carro e moto (ajustáveis em *Configurações*).
6. **Vaga automática**: se nenhuma vaga for escolhida, o sistema aloca a primeira livre do tipo certo e bloqueia placa duplicada no pátio.
7. **Mapa de vagas e indicadores em tempo real**: ocupação, faturamento do dia, últimas movimentações.
8. **Comprovante** de saída imprimível e **exportação do histórico em CSV** (abre no Excel).

### APIs pagas que podem ser integradas depois
- **Consulta de dados pela placa** (marca, modelo, cor automáticos): ex. API Placas / WDAPI. Exigem token pago.
- **Reconhecimento de placa profissional (LPR)**: ex. Plate Recognizer, que tem plano gratuito limitado, para câmeras na cancela.

## Roteiro sugerido para a apresentação (cerca de 5 min)

1. **Painel**: mostrar os indicadores, o mapa de vagas e as movimentações.
2. **Nova entrada (Create)**: escolher *Moto*, mostrar as marcas vindo da API FIPE, escolher um modelo, digitar uma placa Mercosul e ver a validação. A **foto da moto aparece sozinha**. Salvar: a vaga é atribuída automaticamente.
3. **OCR**: clicar em *Ler por foto* e enviar a foto de uma placa.
4. **Pátio (Read/Update)**: buscar a placa, clicar em **Editar**, trocar a cor e salvar.
5. **Saída**: ver o valor calculado automaticamente, escolher Pix e confirmar.
6. **Histórico**: filtrar por data, **exportar CSV** e **excluir** um registro (Delete).
7. **Configurações**: alterar a tarifa e mostrar o valor mudando no Pátio.

## Estrutura

```
PARKIN/
├── index.html      # páginas (painel, entrada, pátio, histórico, config)
├── css/style.css   # identidade visual preto e amarelo
└── js/app.js       # CRUD, regras de negócio e integrações
```

## Equipe

- Quetsia
- Mickaely
- Rayan Batista
- Davi Gabriel
