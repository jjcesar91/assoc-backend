const { Op } = require('sequelize');

// Ambito di un amministratore: un admin gestisce solo gli utenti delle società in
// cui è admin LUI STESSO; il superuser non ha limiti. Il controllo sta qui, sul
// server: l'interfaccia mostra già solo la società selezionata, ma le API sono
// raggiungibili anche senza interfaccia.
class AmbitoError extends Error {
    constructor(message = 'Operazione non consentita per questa società') {
        super(message);
        this.status = 403;
    }
}

const isSuperuser = (reqUser) => reqUser?.role === 'superuser';

// Set degli id delle società amministrate (null = tutte, per il superuser).
// Si parte dalle società del token (verificate al login) e si tengono solo quelle
// in cui la persona è ancora un admin attivo.
async function societaAmministrate(User, reqUser, emailWhere) {
    if (isSuperuser(reqUser)) return null;
    const ids = [...(Array.isArray(reqUser?.societaIds) ? reqUser.societaIds : []), reqUser?.societaId]
        .filter(Number.isInteger);
    if (!ids.length) return new Set();
    const righe = await User.findAll({
        where: {
            [Op.and]: [
                emailWhere(reqUser.email),
                { role: 'admin', societaId: { [Op.in]: ids }, attivo: { [Op.not]: false } },
            ],
        },
        attributes: ['societaId'],
    });
    return new Set(righe.map(r => r.societaId));
}

const inAmbito = (ambito, societaId) => ambito === null || (Number.isInteger(societaId) && ambito.has(societaId));

function richiediSocieta(ambito, societaId) {
    if (!inAmbito(ambito, societaId)) throw new AmbitoError();
}

// Un admin non può agire su un superuser né su utenti di altre società.
function richiediUtente(ambito, target) {
    if (ambito === null) return;
    if (target.role === 'superuser' || !inAmbito(ambito, target.societaId)) {
        throw new AmbitoError('Utente non gestibile da questo account');
    }
}

// Ruoli assegnabili da un admin. Il superuser può assegnarli tutti.
const RUOLI_ADMIN = ['user', 'admin', 'staff', 'socio'];
function richiediRuolo(ambito, ruolo, ruoloAttuale = null) {
    if (ambito === null || ruolo === ruoloAttuale) return;
    if (!RUOLI_ADMIN.includes(ruolo)) throw new AmbitoError('Ruolo non assegnabile');
}

module.exports = { AmbitoError, societaAmministrate, inAmbito, richiediSocieta, richiediUtente, richiediRuolo };
