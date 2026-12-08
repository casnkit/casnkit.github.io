/* Minimal client-side .xlsx writer: SpreadsheetML packed in a store-only ZIP. No dependencies.
 * Exposes window.buildXlsx(marks, lang) -> Blob. */
(function () {
  'use strict';

  const COLUMNS = { // [header, width]
    en: [
      ['Priority', 9], ['Event', 26], ['Position', 34], ['Position code', 14], ['Agency', 30],
      ['Formation type', 18], ['Location', 52], ['Openings', 10], ['Education level', 22], ['Majors', 60],
      ['Min age', 9], ['Max age', 9], ['Min income (Rp)', 16], ['Max income (Rp)', 16], ['STR required', 12],
      ['Notes', 42],
    ],
    id: [
      ['Prioritas', 10], ['Seleksi', 26], ['Jabatan', 34], ['Kode Jabatan', 14], ['Instansi', 30],
      ['Jenis Formasi', 18], ['Lokasi', 52], ['Kuota', 10], ['Jenjang Pendidikan', 22], ['Program Studi', 60],
      ['Usia Min', 9], ['Usia Maks', 10], ['Penghasilan Min (Rp)', 18], ['Penghasilan Maks (Rp)', 18], ['Wajib STR', 12],
      ['Catatan', 42],
    ],
  };
  const META = {
    en: { yes: 'Yes', no: 'No', sheet: 'Shortlist' },
    id: { yes: 'Ya', no: 'Tidak', sheet: 'Daftar Pilihan' },
  };

  const ILLEGAL_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
  const xmlText = (v) => String(v).replace(ILLEGAL_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const splitPipe = (s) => String(s || '').split('|').map((p) => p.trim()).filter(Boolean);
  const colLetter = (i) => String.fromCharCode(65 + i); // < 26 columns

  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  function cell(ref, value, style) {
    if (value == null || value === '') return '';
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
  }

  function sheetFiles(marks, lang) {
    const locale = lang === 'id' ? 'id' : 'en';
    const columns = COLUMNS[locale];
    const meta = META[locale];

    const ordered = Object.values(marks).sort((a, b) => ((a.rank || 0) - (b.rank || 0)) || ((a.addedAt || 0) - (b.addedAt || 0)));
    const rows = ordered.map((m) => {
      const s = m.snap || {};
      return [
        m.rank, m.event_name, s.nama_jabatan, s.jabatan_kode, s.instansi,
        s.jenis_formasi, splitPipe(s.lokasi_formasi).join(' > '), s.jumlah,
        splitPipe(s.group_pendidikan).join(' / '), splitPipe(s.nama_pendidikan).join(', '),
        s.usia_min, s.usia_max, s.penghasilan_min, s.penghasilan_max,
        String(s.is_butuh_str) === '1' ? meta.yes : meta.no, m.note,
      ];
    });

    // Styles: 0 default (top aligned) · 1 header · 2 wrapped text · 3 integer with thousands separator
    const wrapCols = new Set([1, 2, 4, 6, 8, 9, 15]);
    const moneyCols = new Set([12, 13]);
    const out = [`<row r="1" ht="30" customHeight="1">${columns.map(([h], i) => cell(`${colLetter(i)}1`, h, 1)).join('')}</row>`];
    rows.forEach((row, n) => {
      const r = n + 2;
      const cells = row.map((v, i) => cell(`${colLetter(i)}${r}`, v, moneyCols.has(i) ? 3 : wrapCols.has(i) ? 2 : 0));
      out.push(`<row r="${r}">${cells.join('')}</row>`);
    });

    const last = colLetter(columns.length - 1);
    const cols = columns.map(([, w], i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const sheet = `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      + `<sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${out.join('')}</sheetData>`
      + `<autoFilter ref="A1:${last}${Math.max(rows.length + 1, 2)}"/></worksheet>`;

    const styles = `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>'
      + '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>'
      + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
      + '<fill><patternFill patternType="solid"><fgColor rgb="FF0369A1"/><bgColor indexed="64"/></patternFill></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="4">'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>'
      + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">'
      + '<alignment vertical="center" wrapText="1"/></xf>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
      + '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1">'
      + '<alignment vertical="top"/></xf></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    return {
      '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + '</Types>',
      '_rels/.rels': `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}">`
        + `<sheets><sheet name="${xmlText(meta.sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`
        + `<Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
      'xl/styles.xml': styles,
      'xl/worksheets/sheet1.xml': sheet,
    };
  }

  /* ---- store-only ZIP writer ---- */

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function zip(files) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [];
    const central = [];
    let offset = 0;

    for (const [name, content] of Object.entries(files)) {
      const nameBytes = enc.encode(name);
      const data = enc.encode(content);
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint16(8, 0, true);      // stored
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), nameBytes, data);

      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, nameBytes.length, true);
      cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), nameBytes);

      offset += 30 + nameBytes.length + data.length;
    }

    const centralSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, Object.keys(files).length, true);
    end.setUint16(10, Object.keys(files).length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)],
      { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  window.buildXlsx = (marks, lang) => zip(sheetFiles(marks, lang));
})();
