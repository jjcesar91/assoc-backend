// Regole per creare ricevute da file ("Importa ricevute" con "Crea le ricevute mancanti").
// Solo funzioni pure: lettura dal DB e scrittura stanno in PaymentController.importVoci.

// Nome confrontabile: senza accenti, punteggiatura e maiuscole ("A.S.D. Madhouse" = "ASD MADHOUSE")
function normalizzaNome(s) {
    return String(s || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[.'’`]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

// Map nome normalizzato → [soci]. Associazioni per ragione sociale, persone per
// "cognome nome" e "nome cognome".
function indicizzaSoci(soci) {
    const indice = new Map();
    for (const s of soci || []) {
        const nomi = new Set([
            normalizzaNome(s.ragione_sociale),
            normalizzaNome(`${s.cognome || ''} ${s.nome || ''}`),
            normalizzaNome(`${s.nome || ''} ${s.cognome || ''}`),
        ].filter(Boolean));
        for (const n of nomi) {
            if (!indice.has(n)) indice.set(n, []);
            indice.get(n).push(s);
        }
    }
    return indice;
}

// Data reale in formato YYYY-MM-DD
function dataValida(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

// Controlla le righe valide di una ricevuta da creare.
// `formatta(numero, data)` restituisce il numero ricevuta atteso per la società.
// Ritorna { errore } oppure { numero, data, intestatario }.
function controllaNuovaRicevuta(numeroRicevuta, righe, formatta) {
    const date = [...new Set(righe.map(r => String(r.data || '').trim()).filter(Boolean))];
    if (date.length === 0) return { errore: 'data mancante o non valida' };
    if (date.length > 1) return { errore: 'le righe hanno date diverse' };
    const data = date[0];
    if (!dataValida(data)) return { errore: `data non valida (${data})` };

    const nomi = righe.map(r => String(r.intestatario || '').trim()).filter(Boolean);
    if (nomi.length === 0) return { errore: 'intestatario mancante' };
    if (new Set(nomi.map(normalizzaNome)).size > 1) return { errore: 'le righe hanno intestatari diversi' };

    const m = /^(\d{1,9})\//.exec(numeroRicevuta);
    const numero = m ? parseInt(m[1], 10) : 0;
    const atteso = formatta(numero || 1, data);
    if (!numero) return { errore: `numero ricevuta non valido: formato atteso come ${atteso}` };
    if (atteso !== numeroRicevuta) return { errore: `numero ricevuta non coerente con la data: atteso ${atteso}` };

    return { numero, data, intestatario: nomi[0] };
}

module.exports = { normalizzaNome, indicizzaSoci, dataValida, controllaNuovaRicevuta };
