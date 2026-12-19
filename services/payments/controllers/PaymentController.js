const { Payment, PaymentModifica, sequelize } = require('../models');
const { normalizzaNome, indicizzaSoci, controllaNuovaRicevuta } = require('../utils/importRicevute');
const { diffRicevuta, registraEvento, registraModifica, riferimento, euro, dataIt, rispostaStoricoNonScritto } = require('../utils/storicoRicevuta');

// Esegue `fn(t)` in una transazione: se lo storico (ricevuta/socio) non si scrive
// la modifica viene annullata e si risponde 502. Ritorna il risultato di fn, o
// undefined se la risposta è già stata inviata.
async function inTransazioneConStorico(res, fn) {
    const t = await sequelize.transaction();
    try {
        const out = await fn(t);
        if (!t.finished) await t.commit();
        return out;
    } catch (err) {
        if (!t.finished) await t.rollback();
        if (err.code === 'STORICO_SOCIO') { rispostaStoricoNonScritto(res, err); return undefined; }
        throw err;
    }
}
const { Op } = require('sequelize');

// Restituisce la data di inizio dell'anno associativo corrente (come stringa YYYY-MM-DD)
// Se targetAnno è specificato, restituisce l'inizio di quell'anno specifico
function getAnnoStart(tipo, dataInizio, targetAnno) {
    let dd = 1, mm = 1;
    if (tipo === 'associativo') {
        dd = 1; mm = 9;
    } else if (tipo === 'personalizzato' && dataInizio) {
        const parts = dataInizio.split('-');
        dd = parseInt(parts[0], 10);
        mm = parseInt(parts[1], 10);
    }
    // 'solare': dd=1 mm=1 (default)

    if (targetAnno != null) {
        return new Date(targetAnno, mm - 1, dd).toISOString().split('T')[0];
    }

    const today = new Date();
    const year = today.getFullYear();
    const startThisYear = new Date(year, mm - 1, dd);
    const startDate = today >= startThisYear ? startThisYear : new Date(year - 1, mm - 1, dd);
    return startDate.toISOString().split('T')[0];
}

// Restituisce la data di fine (esclusiva) dell'anno associativo (inizio del periodo successivo)
function getAnnoEnd(tipo, dataInizio, targetAnno) {
    const startStr = getAnnoStart(tipo, dataInizio, targetAnno);
    const start = new Date(startStr);
    let dd = 1, mm = 1;
    if (tipo === 'associativo') {
        dd = 1; mm = 9;
    } else if (tipo === 'personalizzato' && dataInizio) {
        const parts = dataInizio.split('-');
        dd = parseInt(parts[0], 10);
        mm = parseInt(parts[1], 10);
    }
    return new Date(start.getFullYear() + 1, mm - 1, dd).toISOString().split('T')[0];
}

// Come il ramo "oggi" di getAnnoStart, ma ancorato a una data di riferimento
// qualsiasi invece che alla data corrente: restituisce l'anno di calendario in
// cui inizia l'anno contabile a cui appartiene `dataRif`. Usato da
// convertiProforma quando l'anno_ricevuta non è specificato esplicitamente, per
// non assegnare per errore la ricevuta all'anno contabile "di oggi" quando si
// registra in un secondo momento una proforma con data_pagamento passata
// (es. conferma massiva delle proforme della Ricevuta Telematica).
function deriveTargetAnnoDaData(dataRif, tipo, dataInizio) {
    const d = new Date(dataRif);
    let dd = 1, mm = 1;
    if (tipo === 'associativo') {
        dd = 1; mm = 9;
    } else if (tipo === 'personalizzato' && dataInizio) {
        const parts = dataInizio.split('-');
        dd = parseInt(parts[0], 10);
        mm = parseInt(parts[1], 10);
    }
    const year = d.getFullYear();
    const startThisYear = new Date(year, mm - 1, dd);
    return d >= startThisYear ? year : year - 1;
}

// Formatta il numero ricevuta secondo la convenzione:
// - Anno solare:         N/ANNO        (es. 10/2026)
// - Anno non solare:     N/ANNO1-AA2   (es. 10/2025-26)
// dataRicevuta: stringa YYYY-MM-DD (opzionale, default oggi)
function formatNumeroRicevuta(numero, tipo, dataInizio, dataRicevuta) {
    const dataRef = dataRicevuta ? new Date(dataRicevuta) : new Date();
    const year = dataRef.getFullYear();

    if (tipo === 'solare') {
        return `${numero}/${year}`;
    }

    let dd = 1, mm = 9; // default associativo (1 settembre)
    if (tipo === 'personalizzato' && dataInizio) {
        const parts = dataInizio.split('-');
        dd = parseInt(parts[0], 10);
        mm = parseInt(parts[1], 10);
    }

    const startThisYear = new Date(year, mm - 1, dd);
    let annoInizio, annoFine;
    if (dataRef >= startThisYear) {
        annoInizio = year;
        annoFine = String(year + 1).slice(-2);
    } else {
        annoInizio = year - 1;
        annoFine = String(year).slice(-2);
    }
    return `${numero}/${annoInizio}-${annoFine}`;
}

// Helper: recupera tipo e dataInizio della societa, passando il token auth del chiamante
async function fetchSocietaTipo(societaId, authHeader) {
    let tipo = null;
    let dataInizio = '01-01';
    try {
        const usersUrl = process.env.USERS_SERVICE_URL || 'http://users_ms:3000';
        const headers = authHeader ? { 'Authorization': authHeader } : {};
        const socRes = await fetch(`${usersUrl}/api/societa/${societaId}`, { headers });
        if (socRes.ok) {
            const societa = await socRes.json();
            tipo = societa.tipo_anno_associativo || 'solare';
            dataInizio = societa.data_inizio_anno_associativo || '01-01';
        } else {
            console.error(`fetchSocietaTipo: risposta non ok (${socRes.status}) per societa ${societaId}`);
        }
    } catch (e) {
        console.error('fetchSocietaTipo: errore fetch:', e.message);
    }
    return { tipo, dataInizio };
}

// Helper: trova l'ultimo progressivo per un dato anno.
// Prima cerca per progressivo_stagione (campo esplicito),
// poi fallback sul numero_ricevuta (pagamenti importati senza progressivo).
async function findLastProgressivoInAnno(societaId, tipo, annoStartStr, annoEndStr) {
    // Metodo primario: progressivo_stagione esplicito + data_ricevuta nel range
    const effectiveAnno = parseInt(annoStartStr.split('-')[0], 10);
    const annoSuffix = tipo === 'solare'
        ? `/${effectiveAnno}`
        : `/${effectiveAnno}-${String(effectiveAnno + 1).slice(-2)}`;

    const byProgressivo = await Payment.findOne({
        where: {
            societa_id: societaId,
            progressivo_stagione: { [Op.not]: null },
            numero_ricevuta: { [Op.like]: `%${annoSuffix}` },
        },
        order: [['progressivo_stagione', 'DESC']],
    });
    if (byProgressivo) return byProgressivo.progressivo_stagione;

    // Fallback: pagamenti importati con numero_ricevuta ma senza progressivo_stagione
    const byNumero = await Payment.findOne({
        where: {
            societa_id: societaId,
            numero_ricevuta: { [Op.like]: `%${annoSuffix}` },
        },
        order: [
            [Payment.sequelize.literal("CAST(SPLIT_PART(numero_ricevuta, '/', 1) AS INTEGER)"), 'DESC'],
        ],
    });
    if (byNumero && byNumero.numero_ricevuta) {
        const num = parseInt(byNumero.numero_ricevuta.split('/')[0], 10);
        if (!isNaN(num)) return num;
    }

    return 0; // Nessun pagamento trovato
}

// ── Unicità quota associativa ───────────────────────────────────────────────
// Un socio può avere UNA sola quota associativa pagata per anno contabile.
// "Pagata" = tipo_documento diverso da 'proforma' e non annullata (stato_pagamento
// che non inizia con '3.'); l'anno è quello a cui appartiene data_pagamento,
// stessa regola usata dal frontend (Soci, Nuova ricevuta).

function hasQuotaAssociativa(quoteTypes) {
    return String(quoteTypes || '').split(',').map(t => t.trim()).includes('quota_associativa');
}

function isPagamentoValido(p) {
    return (p.tipo_documento || 'pagamento') !== 'proforma' && !String(p.stato_pagamento || '').startsWith('3.');
}

// Cerca una quota associativa già pagata dallo stesso socio (per socio_id o
// codice fiscale) nell'anno contabile di `data_pagamento`. Restituisce il
// pagamento trovato oppure null. `excludeId` esclude il record in modifica.
// Cerca nell'anno contabile di `data_pagamento` un documento non annullato dello
// stesso socio (socio_id o codice fiscale) che soddisfi `match`.
// - includeProforma: considera anche le proforme (default: solo pagamenti);
// - societaTipo: { tipo, dataInizio } già noti (es. endpoint pubblici senza token),
//   altrimenti vengono letti dal servizio users con `authHeader`.
async function findDocumentoSocioInAnno({ societa_id, socio_id, codice_fiscale, data_pagamento, excludeId, authHeader, societaTipo, includeProforma = false, match }) {
    if (!societa_id || (!socio_id && !codice_fiscale)) return null;

    const { tipo, dataInizio } = societaTipo || await fetchSocietaTipo(societa_id, authHeader);
    const tipoEffettivo = tipo || 'solare';
    const inizio = dataInizio || '01-01';
    const targetAnno = deriveTargetAnnoDaData(data_pagamento || new Date(), tipoEffettivo, inizio);
    const annoStartStr = getAnnoStart(tipoEffettivo, inizio, targetAnno);
    const annoEndStr = getAnnoEnd(tipoEffettivo, inizio, targetAnno);

    const chi = [];
    if (socio_id) chi.push({ socio_id });
    if (codice_fiscale) chi.push({ codice_fiscale: { [Op.iLike]: codice_fiscale } });

    const condizioni = [
        { [Op.or]: chi },
        { [Op.or]: [{ stato_pagamento: null }, { stato_pagamento: { [Op.notLike]: '3.%' } }] },
    ];
    if (!includeProforma) {
        condizioni.push({ [Op.or]: [{ tipo_documento: null }, { tipo_documento: { [Op.ne]: 'proforma' } }] });
    }
    const where = {
        societa_id,
        data_pagamento: { [Op.gte]: annoStartStr, [Op.lt]: annoEndStr },
        [Op.and]: condizioni,
    };
    if (excludeId) where.id = { [Op.ne]: excludeId };

    const found = await Payment.findAll({ where, order: [['data_pagamento', 'DESC']] });
    return found.find(match) || null;
}

// Quota associativa già PAGATA (no proforma) dallo stesso socio nell'anno.
async function findQuotaAssociativaPagata(opts) {
    return findDocumentoSocioInAnno({ ...opts, includeProforma: false, match: p => hasQuotaAssociativa(p.quote_types) });
}

function quotaDuplicataResponse(res, esistente) {
    const rif = esistente.numero_ricevuta ? ` (ricevuta n. ${esistente.numero_ricevuta})` : '';
    return res.status(409).json({
        error: `Quota associativa già pagata per questo anno${rif}. È consentita una sola quota associativa per anno.`,
        code: 'QUOTA_ASSOCIATIVA_DUPLICATA',
        payment_id: esistente.id,
    });
}

exports.findQuotaAssociativaPagata = findQuotaAssociativaPagata;
exports.findDocumentoSocioInAnno = findDocumentoSocioInAnno;
exports.hasQuotaAssociativa = hasQuotaAssociativa;

exports.getAll = async (req, res) => {
    try {
        const { societa_id, codice_fiscale } = req.query;
        if (!societa_id) {
            return res.status(400).json({ error: 'societa_id is required' });
        }
        const where = { societa_id };
        if (req.query.socio_id) {
            where.socio_id = req.query.socio_id;
        } else if (codice_fiscale) {
            where.codice_fiscale = { [Op.iLike]: codice_fiscale };
        }
        if (req.query.numero_ricevuta) {
            where.numero_ricevuta = req.query.numero_ricevuta;
        }
        if (req.query.product_id) {
            const pid = parseInt(req.query.product_id, 10);
            if (!isNaN(pid)) {
                if (!where[Op.and]) where[Op.and] = [];
                where[Op.and].push(
                    Payment.sequelize.literal(
                        `("product_id" = ${pid} OR ("payment_items" IS NOT NULL AND "payment_items" @> '[{"product_id": ${pid}}]'))`
                    )
                );
            }
        }
        if (req.query.tipo_documento) {
            where.tipo_documento = req.query.tipo_documento;
        }
        if (req.query.origine) {
            where.origine = req.query.origine;
        }
        if (req.query.etichetta) {
            where.etichette = { [Op.iLike]: `%${req.query.etichetta}%` };
        }
        const payments = await Payment.findAll({ where });
        res.json(payments);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch payments' });
    }
};

exports.create = async (req, res) => {
    try {
        const { items, emetti_ricevuta, anno_ricevuta, progressivo_iniziale, ...commonFields } = req.body;

        const tipiRichiesti = Array.isArray(items) && items.length > 0
            ? items.map(i => i.quote_types).join(',')
            : commonFields.quote_types;
        if (hasQuotaAssociativa(tipiRichiesti) && isPagamentoValido(commonFields)) {
            const esistente = await findQuotaAssociativaPagata({
                societa_id: commonFields.societa_id,
                socio_id: commonFields.socio_id,
                codice_fiscale: commonFields.codice_fiscale,
                data_pagamento: commonFields.data_pagamento,
                authHeader: req.headers['authorization'],
            });
            if (esistente) return quotaDuplicataResponse(res, esistente);
        }

        let progressivo_stagione = null;
        let numero_ricevuta = commonFields.numero_ricevuta || null;

        if (emetti_ricevuta === 'SI' && commonFields.societa_id) {
            const targetAnno = anno_ricevuta ? parseInt(anno_ricevuta, 10) : null;
            const { tipo, dataInizio } = await fetchSocietaTipo(commonFields.societa_id, req.headers['authorization']);
            const tipoEffettivo = tipo || 'solare';

            const annoStartStr = getAnnoStart(tipoEffettivo, dataInizio, targetAnno);
            const annoEndStr = getAnnoEnd(tipoEffettivo, dataInizio, targetAnno);

            const lastProgressivo = await findLastProgressivoInAnno(
                commonFields.societa_id, tipoEffettivo, annoStartStr, annoEndStr
            );

            // Numero di partenza scelto dall'operatore: valido solo per la PRIMA
            // ricevuta dell'anno (lastProgressivo === 0). Negli altri casi si prosegue
            // sempre dal progressivo esistente, ignorando eventuali valori inviati.
            let nextProgressivo = lastProgressivo + 1;
            if (lastProgressivo === 0 && progressivo_iniziale != null) {
                const startNum = parseInt(progressivo_iniziale, 10);
                if (!isNaN(startNum) && startNum >= 1) {
                    nextProgressivo = startNum;
                }
            }

            progressivo_stagione = nextProgressivo;
            numero_ricevuta = formatNumeroRicevuta(nextProgressivo, tipoEffettivo, dataInizio, commonFields.data_ricevuta);
        }

        if (Array.isArray(items) && items.length > 0) {
            // Singolo record per l'intera transazione con payment_items come dettaglio
            const subItem = items.find(i => i.quote_types === 'subscription');
            const tessItem = items.find(i => i.quote_types === 'tesseramento');
            const primaryItem = subItem || tessItem || items[0];

            const allTypes = [...new Set(items.map(i => i.quote_types).filter(Boolean))].join(',');
            const totalImporto = items.reduce((sum, i) => sum + parseFloat(i.importo || 0), 0);
            const quoteStr = items.map(i => i.quote).join(' + ');

            // Salva payment_items senza il campo quote (risolto dinamicamente dal product_id)
            const paymentItemsClean = items.map(({ quote: _q, ...rest }) => rest);

            const created = await Payment.create({
                ...commonFields,
                importo: totalImporto,
                quote: quoteStr,
                quote_types: allTypes,
                product_id: primaryItem.product_id || null,
                payment_items: paymentItemsClean,
                data_inizio_abbonamento: subItem?.data_inizio_abbonamento || null,
                data_scadenza_abbonamento: subItem?.data_scadenza_abbonamento || null,
                periodicity_tesseramento: tessItem?.periodicity_tesseramento || null,
                progressivo_stagione,
                numero_ricevuta,
            });
            return res.status(201).json(created);
        }

        // Fallback legacy: singolo payment dall'intero body
        const newPayment = await Payment.create({
            ...commonFields,
            progressivo_stagione,
            numero_ricevuta,
        });
        res.status(201).json(newPayment);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to create payment' });
    }
};

// Trasferimento tra due conti della stessa società: crea in un'unica transazione
// una riga di uscita sul conto di origine e una di entrata sul conto di
// destinazione, entrambe con modalita_pagamento 'Giroconto'. Questo valore non è
// un'opzione selezionabile in anagrafica Conti: è usato solo per marcare le
// righe di prima nota generate da questo endpoint e per escluderle dal bilancio.
exports.giroconto = async (req, res) => {
    try {
        const { societa_id, data_pagamento, importo, conto_uscita, conto_entrata, note } = req.body;

        if (!societa_id) return res.status(400).json({ error: 'societa_id obbligatorio' });
        if (!conto_uscita || !conto_entrata) {
            return res.status(400).json({ error: 'Seleziona conto di uscita e conto di entrata.' });
        }
        if (conto_uscita === conto_entrata) {
            return res.status(400).json({ error: 'Il conto di uscita e il conto di entrata devono essere diversi.' });
        }
        const importoAbs = Math.abs(parseFloat(importo));
        if (!importoAbs || isNaN(importoAbs)) {
            return res.status(400).json({ error: 'Inserisci un importo valido.' });
        }
        if (!data_pagamento) return res.status(400).json({ error: 'data_pagamento obbligatoria' });

        const common = {
            societa_id,
            data_pagamento,
            modalita_pagamento: 'Giroconto',
            quote_types: 'giroconto',
            stato_pagamento: '1. VALIDO CON RICEVUTA',
            note: note || null,
            gruppo_id: null,
        };

        const result = await sequelize.transaction(async (t) => {
            const uscita = await Payment.create({
                ...common,
                importo: -importoAbs,
                quote: `Giroconto verso ${conto_entrata}`,
                conto_destinazione: conto_uscita,
            }, { transaction: t });

            const entrata = await Payment.create({
                ...common,
                importo: importoAbs,
                quote: `Giroconto da ${conto_uscita}`,
                conto_destinazione: conto_entrata,
            }, { transaction: t });

            return { uscita, entrata };
        });

        res.status(201).json(result);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to create giroconto' });
    }
};

// Coppia di righe di un giroconto (uscita sul conto di origine + entrata sul conto di
// destinazione, create insieme da POST /giroconto). Non c'è un collegamento salvato: la
// gemella ha stessa società e data, modalità 'Giroconto', importo opposto e conti incrociati
// ("Giroconto verso X" sull'uscita dal conto Y ↔ "Giroconto da Y" sull'entrata nel conto X).
// Tra più candidate vale la più vicina per data di creazione. → { uscita, entrata } o null
async function coppiaGiroconto(id) {
    const riga = await Payment.findByPk(id);
    if (!riga || riga.modalita_pagamento !== 'Giroconto') return null;
    const importo = parseFloat(riga.importo);
    const candidate = await Payment.findAll({
        where: {
            societa_id: riga.societa_id,
            modalita_pagamento: 'Giroconto',
            data_pagamento: riga.data_pagamento,
            id: { [Op.ne]: riga.id },
        },
    });
    const incrociata = (a, b) => {
        // a = uscita (importo < 0), b = entrata
        return a.quote === `Giroconto verso ${b.conto_destinazione}` && b.quote === `Giroconto da ${a.conto_destinazione}`;
    };
    const gemelle = candidate
        .filter(c => Math.abs(parseFloat(c.importo) + importo) < 0.005)
        .filter(c => (importo < 0 ? incrociata(riga, c) : incrociata(c, riga)))
        .sort((a, b) => Math.abs(new Date(a.createdAt) - new Date(riga.createdAt)) - Math.abs(new Date(b.createdAt) - new Date(riga.createdAt)));
    const gemella = gemelle[0];
    if (!gemella) return { uscita: importo < 0 ? riga : null, entrata: importo >= 0 ? riga : null, riga };
    return importo < 0 ? { uscita: riga, entrata: gemella, riga } : { uscita: gemella, entrata: riga, riga };
}

// PUT /giroconto/:id  { data_pagamento, importo, conto_uscita, conto_entrata, note }
// Modifica entrambe le righe del giroconto (id = una qualsiasi delle due).
exports.aggiornaGiroconto = async (req, res) => {
    try {
        const coppia = await coppiaGiroconto(req.params.id);
        if (!coppia) return res.status(404).json({ error: 'Giroconto non trovato' });
        const { data_pagamento, importo, conto_uscita, conto_entrata, note } = req.body || {};
        if (!conto_uscita || !conto_entrata) return res.status(400).json({ error: 'Seleziona conto di uscita e conto di entrata.' });
        if (conto_uscita === conto_entrata) return res.status(400).json({ error: 'Il conto di uscita e il conto di entrata devono essere diversi.' });
        const importoAbs = Math.abs(parseFloat(importo));
        if (!importoAbs || isNaN(importoAbs)) return res.status(400).json({ error: 'Inserisci un importo valido.' });
        if (!data_pagamento) return res.status(400).json({ error: 'data_pagamento obbligatoria' });

        const modificato_da = req.user?.username || null;
        const comune = { data_pagamento, note: note || null, modificato_da };
        await sequelize.transaction(async (t) => {
            const uscita = { ...comune, importo: -importoAbs, quote: `Giroconto verso ${conto_entrata}`, conto_destinazione: conto_uscita };
            const entrata = { ...comune, importo: importoAbs, quote: `Giroconto da ${conto_uscita}`, conto_destinazione: conto_entrata };
            if (coppia.uscita) await coppia.uscita.update(uscita, { transaction: t });
            if (coppia.entrata) await coppia.entrata.update(entrata, { transaction: t });
            // Riga orfana (gemella cancellata in passato): si ricrea la metà mancante
            const base = { societa_id: coppia.riga.societa_id, modalita_pagamento: 'Giroconto', quote_types: 'giroconto', stato_pagamento: '1. VALIDO CON RICEVUTA', gruppo_id: null };
            if (!coppia.uscita) await Payment.create({ ...base, ...uscita }, { transaction: t });
            if (!coppia.entrata) await Payment.create({ ...base, ...entrata }, { transaction: t });
        });
        return res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Modifica del giroconto non riuscita' });
    }
};

// DELETE /giroconto/:id → elimina entrambe le righe del giroconto
exports.eliminaGiroconto = async (req, res) => {
    try {
        const coppia = await coppiaGiroconto(req.params.id);
        if (!coppia) return res.status(404).json({ error: 'Giroconto non trovato' });
        const ids = [coppia.uscita?.id, coppia.entrata?.id].filter(Boolean);
        await Payment.destroy({ where: { id: ids } });
        return res.json({ eliminate: ids.length });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Eliminazione del giroconto non riuscita' });
    }
};

exports.update = async (req, res) => {
    try {
        const { id } = req.params;
        // origine_modifica: da dove arriva la modifica (solo per lo storico, non è un campo del pagamento)
        const { origine_modifica, ...body } = req.body || {};
        const patch = { ...body, modificato_da: req.user?.username || body.modificato_da || null };

        // Controllo unicità solo se la modifica tocca campi che determinano
        // "quota associativa pagata di quel socio in quell'anno": così le modifiche
        // a note/etichette/ricevute su eventuali duplicati storici restano possibili.
        const CAMPI_QUOTA = ['quote_types', 'payment_items', 'socio_id', 'codice_fiscale', 'data_pagamento', 'tipo_documento', 'stato_pagamento', 'societa_id'];
        if (CAMPI_QUOTA.some(k => k in body)) {
            const attuale = await Payment.findByPk(id);
            if (attuale) {
                const risultato = { ...attuale.get({ plain: true }), ...patch };
                if (hasQuotaAssociativa(risultato.quote_types) && isPagamentoValido(risultato)) {
                    const esistente = await findQuotaAssociativaPagata({
                        societa_id: risultato.societa_id,
                        socio_id: risultato.socio_id,
                        codice_fiscale: risultato.codice_fiscale,
                        data_pagamento: risultato.data_pagamento,
                        excludeId: attuale.id,
                        authHeader: req.headers['authorization'],
                    });
                    if (esistente) return quotaDuplicataResponse(res, esistente);
                }
            }
        }

        // Ogni modifica effettiva resta tracciata (storico ricevuta + storico socio),
        // nella stessa transazione dell'update.
        let nonTrovato = false;
        const aggiornato = await inTransazioneConStorico(res, async (t) => {
            const record = await Payment.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
            if (!record) { nonTrovato = true; return null; }
            const prima = { ...record.get({ plain: true }) };
            await record.update(patch, { transaction: t });
            await registraModifica({ prima, dopo: record.get({ plain: true }), user: req.user, origine: origine_modifica, transaction: t });
            return record;
        });
        if (res.headersSent) return;
        if (nonTrovato) return res.status(404).json({ error: 'Pagamento non trovato' });
        return res.json(await Payment.findByPk(aggiornato.id));
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to update payment' });
    }
};

// GET /:id/modifiche → storico delle modifiche alla ricevuta, dalla più recente
exports.modifiche = async (req, res) => {
    try {
        const p = await Payment.findByPk(req.params.id, { attributes: ['id', 'societa_id'] });
        if (!p) return res.status(404).json({ error: 'Pagamento non trovato' });
        const user = req.user || {};
        const consentite = [...(Array.isArray(user.societaIds) ? user.societaIds : []), user.societaId].filter(v => v != null).map(String);
        if (user.role !== 'superuser' && !consentite.includes(String(p.societa_id))) return res.sendStatus(403);
        const righe = await PaymentModifica.findAll({ where: { payment_id: p.id }, order: [['createdAt', 'DESC']], limit: 100 });
        res.json(righe);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Errore nel recupero delle modifiche' });
    }
};

exports.delete = async (req, res) => {
    try {
        const { id } = req.params;
        let trovato = false;
        await inTransazioneConStorico(res, async (t) => {
            const payment = await Payment.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
            if (!payment) return;
            trovato = true;
            const p = payment.get({ plain: true });
            await payment.destroy({ transaction: t });
            await registraEvento({
                p, tipo: 'eliminazione', user: req.user, origine: req.query.origine, transaction: t,
                descrizione: `Eliminata ${riferimento(p)} (${euro(p.importo)})`,
            });
        });
        if (res.headersSent) return;
        if (trovato) return res.status(204).send();
        return res.status(404).json({ error: 'Payment not found' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to delete payment' });
    }
};

exports.deleteProforma = async (req, res) => {
    try {
        const { id } = req.params;
        const payment = await Payment.findOne({ where: { id } });
        if (!payment) {
            return res.status(404).json({ error: 'Payment not found' });
        }
        if (payment.tipo_documento !== 'proforma') {
            return res.status(403).json({ error: 'Only proforma payments can be deleted with this endpoint' });
        }
        await inTransazioneConStorico(res, async (t) => {
            const p = payment.get({ plain: true });
            await payment.destroy({ transaction: t });
            await registraEvento({
                p, tipo: 'eliminazione', user: req.user, origine: req.query.origine, transaction: t,
                descrizione: `Eliminata ${riferimento(p)} (${euro(p.importo)})`,
            });
        });
        if (res.headersSent) return;
        return res.status(204).send();
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to delete proforma' });
    }
};

// Restituisce il prossimo numero ricevuta formattato (per anteprima nel frontend)
exports.getNextNumero = async (req, res) => {
    try {
        const { societa_id, anno } = req.query;
        if (!societa_id) return res.status(400).json({ error: 'societa_id is required' });

        const targetAnno = anno ? parseInt(anno, 10) : null;

        const { tipo, dataInizio } = await fetchSocietaTipo(societa_id, req.headers['authorization']);
        const tipoEffettivo = tipo || 'solare';

        const annoStartStr = getAnnoStart(tipoEffettivo, dataInizio, targetAnno);
        const annoEndStr = getAnnoEnd(tipoEffettivo, dataInizio, targetAnno);

        const lastProgressivo = await findLastProgressivoInAnno(
            societa_id, tipoEffettivo, annoStartStr, annoEndStr
        );

        // Data dell'ultima ricevuta emessa nell'anno selezionato: usata dal frontend
        // come limite inferiore selezionabile per la data documento, per non
        // spezzare la cronologia della numerazione progressiva. Contano solo le
        // ricevute numerate: operazioni di Prima Nota, pagamenti senza ricevuta e
        // proforma non hanno numero e non devono spostare il limite. Le ricevute
        // annullate (stato_pagamento che inizia con '3.') vengono ignorate, così
        // che si consideri la precedente valida. annoEndStr è esclusivo.
        const dataDocumento = Payment.sequelize.fn(
            'COALESCE', Payment.sequelize.col('data_ricevuta'), Payment.sequelize.col('data_pagamento')
        );
        const lastPayment = await Payment.findOne({
            where: {
                [Op.and]: [
                    { societa_id },
                    { numero_ricevuta: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: '' }] } },
                    { [Op.or]: [{ tipo_documento: null }, { tipo_documento: { [Op.ne]: 'proforma' } }] },
                    { [Op.or]: [{ stato_pagamento: null }, { stato_pagamento: { [Op.notLike]: '3.%' } }] },
                    Payment.sequelize.where(dataDocumento, { [Op.gte]: annoStartStr }),
                    Payment.sequelize.where(dataDocumento, { [Op.lt]: annoEndStr }),
                ],
            },
            order: [[dataDocumento, 'DESC']],
            attributes: [[dataDocumento, 'data_documento']],
            raw: true,
        });
        const lastPaymentDate = lastPayment?.data_documento || null;

        const nextNumero = lastProgressivo + 1;
        const formatted = formatNumeroRicevuta(nextNumero, tipoEffettivo, dataInizio, annoStartStr);
        res.json({ nextNumero, formatted, lastPaymentDate });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to get next numero' });
    }
};

exports.bulk = async (req, res) => {
    try {
        const { payments: rows } = req.body;
        if (!Array.isArray(rows) || rows.length === 0) {
            return res.status(400).json({ error: 'payments array is required' });
        }
        const created = await Payment.bulkCreate(rows, { returning: true });
        res.status(201).json({ count: created.length });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to bulk create payments' });
    }
};

exports.convertiProforma = async (req, res) => {
    try {
        const { id } = req.params;
        const { anno_ricevuta, data_ricevuta, progressivo_iniziale, conto_destinazione } = req.body;

        const payment = await Payment.findByPk(id);
        if (!payment) return res.status(404).json({ error: 'Payment not found' });
        if (payment.tipo_documento !== 'proforma') {
            return res.status(400).json({ error: 'Il pagamento non è di tipo proforma' });
        }

        if (hasQuotaAssociativa(payment.quote_types) && !String(payment.stato_pagamento || '').startsWith('3.')) {
            const esistente = await findQuotaAssociativaPagata({
                societa_id: payment.societa_id,
                socio_id: payment.socio_id,
                codice_fiscale: payment.codice_fiscale,
                data_pagamento: payment.data_pagamento,
                excludeId: payment.id,
                authHeader: req.headers['authorization'],
            });
            if (esistente) return quotaDuplicataResponse(res, esistente);
        }

        const { tipo, dataInizio } = await fetchSocietaTipo(payment.societa_id, req.headers['authorization']);
        const tipoEffettivo = tipo || 'solare';

        // Se l'anno non è specificato esplicitamente (come nella conferma massiva
        // delle proforme della Ricevuta Telematica), lo si deduce dalla data di
        // pagamento della proforma stessa — MAI da "oggi", altrimenti una proforma
        // con data passata verrebbe assegnata all'anno contabile sbagliato.
        const targetAnno = anno_ricevuta
            ? parseInt(anno_ricevuta, 10)
            : deriveTargetAnnoDaData(payment.data_pagamento || new Date(), tipoEffettivo, dataInizio);

        const annoStartStr = getAnnoStart(tipoEffettivo, dataInizio, targetAnno);
        const annoEndStr = getAnnoEnd(tipoEffettivo, dataInizio, targetAnno);

        const lastProgressivo = await findLastProgressivoInAnno(
            payment.societa_id, tipoEffettivo, annoStartStr, annoEndStr
        );

        // Numero di partenza scelto dall'operatore: valido solo per la PRIMA
        // ricevuta dell'anno (lastProgressivo === 0).
        let nextProgressivo = lastProgressivo + 1;
        if (lastProgressivo === 0 && progressivo_iniziale != null) {
            const startNum = parseInt(progressivo_iniziale, 10);
            if (!isNaN(startNum) && startNum >= 1) {
                nextProgressivo = startNum;
            }
        }
        const dataRicevutaEff = data_ricevuta || payment.data_pagamento;
        const numero_ricevuta = formatNumeroRicevuta(nextProgressivo, tipoEffettivo, dataInizio, dataRicevutaEff);

        const updatePayload = {
            tipo_documento: 'pagamento',
            emetti_ricevuta: 'SI',
            progressivo_stagione: nextProgressivo,
            numero_ricevuta,
            data_ricevuta: dataRicevutaEff,
            modificato_da: req.user?.username || null,
        };
        // Usato dalla conferma massiva delle proforme della Ricevuta Telematica,
        // che non passa da un conto scelto manualmente in un form.
        if (conto_destinazione) {
            updatePayload.conto_destinazione = conto_destinazione;
        }

        const ok = await inTransazioneConStorico(res, async (t) => {
            const prima = { ...payment.get({ plain: true }) };
            await payment.update(updatePayload, { transaction: t });
            const dopo = payment.get({ plain: true });
            const modifiche = diffRicevuta(prima, dopo);
            await registraEvento({
                p: dopo, tipo: 'registrazione', user: req.user, origine: req.body?.origine, transaction: t, modifiche,
                descrizione: `Proforma #${dopo.id} registrata come pagamento: ricevuta n. ${numero_ricevuta} del ${dataIt(dataRicevutaEff)} (${euro(dopo.importo)})`,
            });
            return true;
        });
        if (!ok) return;

        const updated = await Payment.findByPk(id);
        res.json(updated);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to convert proforma' });
    }
};

exports.annulla = async (req, res) => {
    try {
        const { id } = req.params;
        let trovato = false;
        await inTransazioneConStorico(res, async (t) => {
            const payment = await Payment.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
            if (!payment) return;
            trovato = true;
            if (String(payment.stato_pagamento || '').startsWith('3.')) return; // già annullata
            await payment.update({ stato_pagamento: '3. ANNULLATO CON RICEVUTA', modificato_da: req.user?.username || null }, { transaction: t });
            const p = payment.get({ plain: true });
            await registraEvento({
                p, tipo: 'annullamento', user: req.user, origine: req.body?.origine, transaction: t,
                descrizione: `Annullata ${riferimento(p)} (${euro(p.importo)})`,
            });
        });
        if (res.headersSent) return;
        if (!trovato) return res.status(404).json({ error: 'Payment not found' });
        return res.json(await Payment.findByPk(id));
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to annul payment' });
    }
};

// ── Import ricevute da file ─────────────────────────────────────────────────
// Per ogni numero ricevuta del file: se esiste ne sostituisce le voci; se non esiste
// la salta oppure, con crea_mancanti, la crea (pagamento con ricevuta).
// Body: {
//   societa_id,
//   items: [{ numero_ricevuta, rows: [{ quota, importo, product_id, quote_types, valido, data, intestatario }] }],
//   crea_mancanti,                           // default false
//   modalita_pagamento, conto_destinazione,  // per le ricevute create (obbligatori, tranne in anteprima)
//   anteprima,                               // true = stessi controlli, nessuna scrittura
// }
// Risposta: { created, updated, notFound, errors, esiti: [{ numero_ricevuta, esito, socio?, avviso?, errore? }] }
// con esito 'creata' | 'aggiornata' | 'non_trovata' | 'errore'.
exports.importVoci = async (req, res) => {
    try {
        const { societa_id, items, modalita_pagamento, conto_destinazione } = req.body;
        const creaMancanti = req.body.crea_mancanti === true;
        const anteprima = req.body.anteprima === true;
        if (!societa_id || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ error: 'societa_id e items sono obbligatori' });
        }
        if (creaMancanti && !anteprima && (!modalita_pagamento || !conto_destinazione)) {
            return res.status(400).json({ error: 'Scegli modalità di pagamento e conto per le ricevute da creare.' });
        }

        // Servono solo per creare: se non si leggono ci si ferma, per non assegnare
        // numeri nel formato sbagliato o perdere il collegamento ai soci.
        let societaTipo = null;
        let soci = null;
        if (creaMancanti) {
            societaTipo = await fetchSocietaTipo(societa_id, req.headers['authorization']);
            const usersUrl = process.env.USERS_SERVICE_URL || 'http://users_ms:3000';
            const headers = req.headers['authorization'] ? { 'Authorization': req.headers['authorization'] } : {};
            const sociRes = await fetch(`${usersUrl}/api/soci?societa_id=${encodeURIComponent(societa_id)}`, { headers }).catch(() => null);
            const elenco = sociRes?.ok ? await sociRes.json() : null;
            if (!societaTipo.tipo || !Array.isArray(elenco)) {
                return res.status(502).json({ error: 'Impossibile leggere i dati della società o dei soci: nessuna ricevuta importata. Riprova.' });
            }
            soci = indicizzaSoci(elenco);
        }

        const results = { created: [], updated: [], notFound: [], errors: [], esiti: [] };
        const errore = (numero_ricevuta, error) => {
            results.errors.push({ numero_ricevuta, error });
            results.esiti.push({ numero_ricevuta, esito: 'errore', errore: error });
        };
        // Quote associative che questa stessa anteprima creerebbe (non ancora nel DB)
        const quoteInAnteprima = new Map();

        for (const item of items) {
            const { numero_ricevuta, rows } = item;
            if (!numero_ricevuta || !Array.isArray(rows) || rows.length === 0) continue;

            try {
                // Filtra solo le righe valide (VALIDO=1)
                const validRows = rows.filter(r => r.valido !== false && r.valido !== 0 && r.valido !== '0');
                if (validRows.length === 0) {
                    errore(numero_ricevuta, 'nessuna riga valida (VALIDO deve essere 1)');
                    continue;
                }
                if (validRows.some(r => r.importo == null || r.importo === '' || !Number.isFinite(Number(r.importo)))) {
                    errore(numero_ricevuta, 'importo mancante o non valido');
                    continue;
                }

                const totale = Math.round(validRows.reduce((sum, r) => sum + Number(r.importo), 0) * 100) / 100;
                const allTypes = [...new Set(validRows.map(r => r.quote_types).filter(Boolean))].join(',');

                const payment = await Payment.findOne({ where: { societa_id, numero_ricevuta } });

                // ── Ricevuta esistente: sostituisce le voci
                if (payment) {
                    if (!anteprima) {
                        await sequelize.transaction(async (t) => {
                            const prima = { ...payment.get({ plain: true }) };
                            await payment.update({
                                payment_items: validRows.map(r => ({
                                    importo: Number(r.importo),
                                    product_id: r.product_id || null,
                                    quote_types: r.quote_types || null,
                                })),
                                quote: validRows.map(r => r.quota).join(', '),
                                importo: totale,
                                ...(allTypes ? { quote_types: allTypes } : {}),
                                modificato_da: req.user?.username || null,
                            }, { transaction: t });
                            await registraModifica({ prima, dopo: payment.get({ plain: true }), user: req.user, origine: 'import', transaction: t });
                        });
                    }
                    results.updated.push(numero_ricevuta);
                    results.esiti.push({ numero_ricevuta, esito: 'aggiornata' });
                    continue;
                }

                if (!creaMancanti) {
                    results.notFound.push(numero_ricevuta);
                    results.esiti.push({ numero_ricevuta, esito: 'non_trovata' });
                    continue;
                }

                // ── Ricevuta mancante: la crea con il numero e la data del file
                const { tipo, dataInizio } = societaTipo;
                const nuova = controllaNuovaRicevuta(numero_ricevuta, validRows,
                    (n, data) => formatNumeroRicevuta(n, tipo, dataInizio, data));
                if (nuova.errore) { errore(numero_ricevuta, nuova.errore); continue; }

                const trovati = soci.get(normalizzaNome(nuova.intestatario)) || [];
                const socio = trovati.length === 1 ? trovati[0] : null;
                const avviso = trovati.length > 1 ? 'più soci con questo nome: ricevuta non collegata'
                    : !socio ? 'nessun socio con questo nome: ricevuta non collegata' : null;

                if (socio && hasQuotaAssociativa(allTypes)) {
                    const chiave = `${socio.id}:${deriveTargetAnnoDaData(nuova.data, tipo, dataInizio)}`;
                    const esistente = await findQuotaAssociativaPagata({
                        societa_id, socio_id: socio.id, codice_fiscale: socio.codice_fiscale,
                        data_pagamento: nuova.data, societaTipo,
                    });
                    const altra = esistente ? (esistente.numero_ricevuta || `#${esistente.id}`) : quoteInAnteprima.get(chiave);
                    if (altra) {
                        errore(numero_ricevuta, `quota associativa già pagata per questo anno (ricevuta n. ${altra})`);
                        continue;
                    }
                    if (anteprima) quoteInAnteprima.set(chiave, numero_ricevuta);
                }

                if (!anteprima) {
                    const creata = await sequelize.transaction(async (t) => {
                        // Due import contemporanei della stessa società non creano doppioni
                        await sequelize.query('SELECT pg_advisory_xact_lock(:ns, :id)', {
                            replacements: { ns: 7301, id: Number(societa_id) }, transaction: t,
                        });
                        if (await Payment.findOne({ where: { societa_id, numero_ricevuta }, transaction: t })) return false;
                        const principale = validRows.find(r => r.quote_types === 'subscription')
                            || validRows.find(r => r.quote_types === 'tesseramento') || validRows[0];
                        const p = await Payment.create({
                            societa_id,
                            intestatario: nuova.intestatario,
                            socio_id: socio?.id || null,
                            codice_fiscale: socio?.codice_fiscale || null,
                            partita_iva: socio?.partita_iva || null,
                            data_pagamento: nuova.data,
                            data_ricevuta: nuova.data,
                            numero_ricevuta,
                            progressivo_stagione: nuova.numero,
                            modalita_pagamento,
                            conto_destinazione,
                            importo: totale,
                            // ' + ' è il separatore letto dalla stampa; `quote` sulla voce
                            // serve alle voci senza prodotto abbinato
                            quote: validRows.map(r => r.quota).join(' + '),
                            quote_types: allTypes || null,
                            product_id: principale.product_id || null,
                            payment_items: validRows.map(r => ({
                                importo: Number(r.importo),
                                product_id: r.product_id || null,
                                quote_types: r.quote_types || null,
                                quote: r.quota || null,
                            })),
                            tipo_documento: 'pagamento',
                            stato_pagamento: '1. VALIDO CON RICEVUTA',
                            utente_id: req.user?.id || null,
                            utente_nome: req.user?.username || req.user?.email || null,
                        }, { transaction: t });
                        await registraEvento({
                            p: { ...p.get({ plain: true }) }, tipo: 'import',
                            descrizione: `Creata da file ${riferimento(p)} del ${dataIt(nuova.data)} (${euro(totale)})`,
                            user: req.user, origine: 'import', transaction: t,
                        });
                        return true;
                    });
                    if (!creata) { errore(numero_ricevuta, 'ricevuta creata nel frattempo da un altro import'); continue; }
                }
                results.created.push(numero_ricevuta);
                results.esiti.push({
                    numero_ricevuta, esito: 'creata',
                    socio: socio ? (socio.ragione_sociale || `${socio.cognome || ''} ${socio.nome || ''}`.trim()) : null,
                    avviso,
                });
            } catch (e) {
                console.error(`importVoci ${numero_ricevuta}:`, e.message);
                errore(numero_ricevuta, e.message);
            }
        }

        res.json(results);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Errore durante l\'import delle ricevute' });
    }
};

// ── Import ordini da Odoo ───────────────────────────────────────────────────
// Body: { societa_id, rows: [{ riferimento_ordine, cliente, stato_fattura, totale, data_ordine, etichette, addetto_vendite }] }
// - riferimento_ordine "S00217" → numero 217 → numero_ricevuta "217/ANNO"
// - stato_fattura "Da fatturare" → proforma, "Interamente fatturato" → pagamento
// - Abort se qualsiasi numero_ricevuta calcolato esiste già per la societa
exports.importOdooOrdini = async (req, res) => {
    try {
        const { societa_id, rows } = req.body;
        if (!societa_id || !Array.isArray(rows) || rows.length === 0) {
            return res.status(400).json({ error: 'societa_id e rows sono obbligatori' });
        }

        const { tipo, dataInizio } = await fetchSocietaTipo(societa_id, req.headers['authorization']);
        const tipoEffettivo = tipo || 'solare';

        // Parsa ogni riferimento_ordine e calcola il numero_ricevuta formattato
        const parsed = rows.map(row => {
            const refStr = (row.riferimento_ordine || '').trim();
            const numStr = refStr.replace(/^[Ss]+0*/,'');
            const numero = parseInt(numStr, 10);
            if (isNaN(numero) || numero <= 0) {
                throw new Error(`Riferimento ordine non valido: "${refStr}"`);
            }
            const numeroRicevuta = formatNumeroRicevuta(numero, tipoEffettivo, dataInizio, row.data_ordine);
            return { ...row, _numero: numero, _numeroRicevuta: numeroRicevuta };
        });

        // Controlla duplicati interni al file
        const ricevuteNelFile = parsed.map(r => r._numeroRicevuta);
        const duplicatiInterni = ricevuteNelFile.filter((v, i) => ricevuteNelFile.indexOf(v) !== i);
        if (duplicatiInterni.length > 0) {
            return res.status(409).json({
                error: 'Numeri ricevuta duplicati nel file',
                conflitti: [...new Set(duplicatiInterni)],
            });
        }

        // Controlla conflitti con il database
        const esistenti = await Payment.findAll({
            where: {
                societa_id,
                numero_ricevuta: { [Op.in]: ricevuteNelFile },
            },
            attributes: ['numero_ricevuta'],
        });
        if (esistenti.length > 0) {
            return res.status(409).json({
                error: 'Numeri ricevuta già presenti nel database',
                conflitti: esistenti.map(p => p.numero_ricevuta),
            });
        }

        // Recupera soci per match nome → socio_id
        let sociByName = {};
        try {
            const usersUrl = process.env.USERS_SERVICE_URL || 'http://users_ms:3000';
            const headers = req.headers['authorization'] ? { 'Authorization': req.headers['authorization'] } : {};
            const socioRes = await fetch(`${usersUrl}/api/soci?societa_id=${societa_id}`, { headers });
            if (socioRes.ok) {
                const soci = await socioRes.json();
                if (Array.isArray(soci)) {
                    soci.forEach(s => {
                        const key = (s.ragione_sociale || '').toLowerCase().trim();
                        if (key) sociByName[key] = s.id;
                    });
                }
            }
        } catch (e) {
            console.error('importOdooOrdini: errore lookup soci:', e.message);
        }

        // Costruisce i record da inserire
        const toInsert = parsed.map(row => {
            const clienteKey = (row.cliente || '').toLowerCase().trim();
            const socio_id = sociByName[clienteKey] || null;
            const tipo_documento = row.stato_fattura === 'Interamente fatturato' ? 'pagamento' : 'proforma';

            return {
                societa_id,
                intestatario: row.cliente || null,
                socio_id,
                importo: parseFloat(row.totale) || 0,
                data_pagamento: row.data_ordine || null,
                data_ricevuta: tipo_documento === 'pagamento' ? row.data_ordine || null : null,
                numero_ricevuta: row._numeroRicevuta,
                progressivo_stagione: row._numero,
                tipo_documento,
                stato_pagamento: tipo_documento === 'pagamento' ? '1. VALIDO CON RICEVUTA' : null,
                utente_nome: row.addetto_vendite || null,
                etichette: row.etichette || null,
            };
        });

        const created = await Payment.bulkCreate(toInsert, { returning: true });
        res.status(201).json({ count: created.length });
    } catch (err) {
        console.error('importOdooOrdini error:', err);
        res.status(500).json({ error: err.message || 'Errore durante l\'import degli ordini Odoo' });
    }
};

// Endpoint interno (service-to-service, protetto da requireInternal) usato dal
// job di automazioni email del servizio users per l'automazione "abbonamento":
// restituisce gli abbonamenti con scadenza impostata per una società, esclusi
// quelli annullati (stato_pagamento che inizia con '3.').
exports.abbonamentiScadenza = async (req, res) => {
    try {
        const { societaId } = req.query;
        if (!societaId) {
            return res.status(400).json({ error: 'societaId is required' });
        }
        // Solo pagamenti effettivi: niente annullati né proforma (ricevute provvisorie non pagate)
        const payments = await Payment.findAll({
            where: {
                societa_id: societaId,
                quote_types: { [Op.iLike]: '%subscription%' },
                stato_pagamento: { [Op.notLike]: '3.%' },
                [Op.or]: [{ tipo_documento: null }, { tipo_documento: { [Op.ne]: 'proforma' } }],
            },
            attributes: ['id', 'socio_id', 'intestatario', 'product_id', 'data_scadenza_abbonamento', 'payment_items'],
        });
        // Un pagamento con più prodotti è un solo record: le scadenze sono nelle singole
        // voci (payment_items). Per ogni socio e abbonamento (product_id, con fallback sul
        // singolo pagamento se il prodotto non è tracciato) vale solo la scadenza più
        // recente: un rinnovo sostituisce la precedente, che altrimenti farebbe partire un
        // promemoria per un abbonamento già rinnovato. Le rate dello stesso abbonamento
        // hanno la stessa scadenza e confluiscono nella stessa voce. abbonamento_id è usato
        // dal chiamante come chiave di idempotenza.
        const ultime = new Map();
        for (const p of payments) {
            if (p.socio_id == null) continue;
            const voci = Array.isArray(p.payment_items) ? p.payment_items : [];
            const vociAbb = voci.filter(v => String(v.quote_types || '').trim().toLowerCase() === 'subscription');
            const scadenze = vociAbb.length > 0
                ? vociAbb.map((v) => ({
                    abbonamentoId: v.product_id ?? p.id,
                    scadenza: v.data_scadenza_abbonamento || (vociAbb.length === 1 ? p.data_scadenza_abbonamento : null),
                }))
                : [{ abbonamentoId: p.product_id ?? p.id, scadenza: p.data_scadenza_abbonamento }];
            for (const { abbonamentoId, scadenza } of scadenze) {
                if (!scadenza) continue;
                const data = String(scadenza).slice(0, 10);
                const key = `${p.socio_id}:${abbonamentoId}`;
                const esistente = ultime.get(key);
                if (!esistente || data > esistente.data_scadenza_abbonamento) {
                    ultime.set(key, {
                        socio_id: p.socio_id,
                        intestatario: p.intestatario,
                        abbonamento_id: abbonamentoId,
                        data_scadenza_abbonamento: data,
                    });
                }
            }
        }
        res.status(200).json(Array.from(ultime.values()));
    } catch (err) {
        console.error('abbonamentiScadenza error:', err);
        res.status(500).json({ error: err.message });
    }
};
