'use strict';

// Aspetto della scheda della società nella scelta associazione dell'Area Soci
// (Configurazione → Aspetto). Idempotente: le colonne possono già esistere per via
// di `sequelize.sync({ alter: true })`.
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('societa');
    if (!table.area_soci_colore) {
      await queryInterface.addColumn('societa', 'area_soci_colore', { type: Sequelize.STRING(7), allowNull: true });
    }
    if (!table.area_soci_testo) {
      await queryInterface.addColumn('societa', 'area_soci_testo', { type: Sequelize.STRING(80), allowNull: true });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('societa', 'area_soci_testo');
    await queryInterface.removeColumn('societa', 'area_soci_colore');
  }
};
