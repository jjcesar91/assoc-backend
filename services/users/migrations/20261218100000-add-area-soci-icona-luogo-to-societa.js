'use strict';

// Icona e visibilità del comune nella scheda della società nella scelta associazione
// dell'Area Soci (Configurazione → Frontend Soci). Idempotente: le colonne possono
// già esistere per via di `sequelize.sync({ alter: true })`.
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('societa');
    if (!table.area_soci_icona) {
      await queryInterface.addColumn('societa', 'area_soci_icona', { type: Sequelize.STRING(40), allowNull: true });
    }
    if (!table.area_soci_mostra_luogo) {
      await queryInterface.addColumn('societa', 'area_soci_mostra_luogo', { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('societa', 'area_soci_mostra_luogo');
    await queryInterface.removeColumn('societa', 'area_soci_icona');
  }
};
