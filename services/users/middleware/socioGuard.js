// Ruolo "socio" (Area Soci): da montare dopo authenticateToken.
//
// I controller di questo servizio sono pensati per gli operatori e non
// verificano chi chiede cosa: senza questo filtro un socio, con il proprio
// token, poteva leggere, modificare o cancellare qualunque socio.
// Al socio restano solo le rotte usate dal suo frontend, sui propri dati; dalle
// risposte si tolgono i campi segreti (password in chiaro, credenziali SMTP).
// Gli altri ruoli passano invariati.

const SEGRETI = new Set(['frontend_password_plain', 'password', 'smtp_password', 'smtp_user']);

function ripulisci(v) {
    if (v && typeof v.toJSON === 'function' && !(v instanceof Date)) v = v.toJSON();
    if (Array.isArray(v)) return v.map(ripulisci);
    if (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) {
        const out = {};
        for (const [k, val] of Object.entries(v)) if (!SEGRETI.has(k)) out[k] = ripulisci(val);
        return out;
    }
    return v;
}

const societaConsentite = (user) =>
    [user.societaId, ...(Array.isArray(user.societaIds) ? user.societaIds : [])]
        .map(Number).filter(Number.isInteger);

function consentito(req) {
    const own = Number(req.user.socio_ref_id);
    const { method, path } = req;
    let m;
    if ((m = path.match(/^\/soci\/(\d+)\/?$/))) return method === 'GET' && Number(m[1]) === own;
    if ((m = path.match(/^\/soci\/(\d+)\/comunicazioni\/?$/))) {
        // POST: email con le istruzioni di bonifico inviata dal negozio, solo a sé stessi
        return (method === 'GET' || method === 'POST') && Number(m[1]) === own;
    }
    if (/^\/societa\/?$/.test(path)) return method === 'GET'; // il controller filtra per token
    if ((m = path.match(/^\/societa\/(\d+)\/?$/))) return method === 'GET' && societaConsentite(req.user).includes(Number(m[1]));
    if (/^\/licenza-corrente\/?$/.test(path)) return method === 'GET';
    return false;
}

module.exports = function socioGuard(req, res, next) {
    if (req.user?.role !== 'socio') return next();
    if (!consentito(req)) return res.status(403).json({ error: 'Operazione non consentita' });
    if (req.method === 'POST' && req.body) delete req.body.allegati;
    const json = res.json.bind(res);
    res.json = (body) => json(ripulisci(body));
    return next();
};

module.exports.ripulisci = ripulisci;
