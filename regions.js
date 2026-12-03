// Werkgebieden voor de regio-exclusiviteit. Gedeeld door server (require) en
// de browser (window.HUISCHECK_REGIONS), zodat de lijst nooit uit elkaar loopt.
(function (root, factory) {
  const data = factory();
  if (typeof module === 'object' && module.exports) module.exports = data;
  else root.HUISCHECK_REGIONS = data;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  return {
    maxTeams: 2,
    regions: [
      { name: 'Alkmaar & Dijk en Waard', province: 'Noord-Holland' },
      { name: 'Kop van Noord-Holland', province: 'Noord-Holland' },
      { name: 'West-Friesland', province: 'Noord-Holland' },
      { name: 'Kennemerland & Haarlem', province: 'Noord-Holland' },
      { name: 'Groot-Amsterdam & Zaanstreek', province: 'Noord-Holland' },
      { name: 'Gooi en Vechtstreek', province: 'Noord-Holland' },
      { name: 'Haaglanden & Leiden', province: 'Zuid-Holland' },
      { name: 'Rotterdam & Rijnmond', province: 'Zuid-Holland' },
      { name: 'Drechtsteden & Groene Hart', province: 'Zuid-Holland' },
      { name: 'Stad Utrecht & Stichtse Vecht', province: 'Utrecht' },
      { name: 'Amersfoort & Vallei', province: 'Utrecht' },
      { name: 'West-Brabant (Breda / Roosendaal)', province: 'Noord-Brabant' },
      { name: 'Midden-Brabant (Tilburg)', province: 'Noord-Brabant' },
      { name: 'Noordoost-Brabant (Den Bosch)', province: 'Noord-Brabant' },
      { name: 'Zuidoost-Brabant (Eindhoven)', province: 'Noord-Brabant' },
      { name: 'Arnhem & Liemers', province: 'Gelderland' },
      { name: 'Nijmegen & Rivierenland', province: 'Gelderland' },
      { name: 'Veluwe & Apeldoorn', province: 'Gelderland' },
      { name: 'Achterhoek', province: 'Gelderland' },
      { name: 'Twente (Enschede / Hengelo)', province: 'Overijssel' },
      { name: 'Zwolle & Salland', province: 'Overijssel' },
      { name: 'Flevoland (Almere / Lelystad)', province: 'Flevoland' },
      { name: 'Groningen', province: 'Groningen' },
      { name: 'Friesland', province: 'Friesland' },
      { name: 'Drenthe', province: 'Drenthe' },
      { name: 'Zeeland', province: 'Zeeland' },
      { name: 'Noord- & Midden-Limburg', province: 'Limburg' },
      { name: 'Zuid-Limburg', province: 'Limburg' }
    ]
  };
});
