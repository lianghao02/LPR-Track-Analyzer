/* 畫面核對與 Excel 共用相同的計數、時間條件與說明。 */
(function (root) {
    'use strict';

    const version = 'v1.1.0';
    const title = '分析條件與資料核對';
    const hh = (h) => String(h).padStart(2, '0');

    function timeLabel(state) {
        if (state.selectedHours.size) {
            return [...state.selectedHours].sort((a, b) => a - b).map(h => hh(h) + ' 時').join('、');
        }
        return state.startTime + '–' + state.endTime + (state.startTime > state.endTime ? '（跨夜）' : '');
    }

    function auditRows(state) {
        const { allRecords, filteredRecords, importStats, dedupRemoved } = state;
        const first = allRecords[0];
        const last = allRecords[allRecords.length - 1];
        const before = filteredRecords.length + dedupRemoved;
        const dedup = state.enableDedup && state.dedupSeconds > 0;
        const overnight = !state.selectedHours.size && state.startTime > state.endTime;
        const dates = [...state.selectedDays].sort();
        const rows = [
            ['匯入', '匯入檔次', state.fileNames.length],
            ['匯入', '讀入列數', importStats.totalRead],
            ['匯入', '無效列', importStats.skipped],
            ['匯入', '完全重複', importStats.importDuplicates],
            ['匯入', '分析用筆數', allRecords.length],
            ['匯入', '資料期間', first.rocDateTime + ' ～ ' + last.rocDateTime],
            ['品質', '分析用資料缺座標', allRecords.filter(r => r.lat === null).length],
            ['品質', '分析用資料無原始備註', allRecords.filter(r => !r.hasOriginalRemark).length],
            ['篩選', '時段', timeLabel(state)],
            ['篩選', '時間邊界', state.selectedHours.size ? '自選整小時，每小時含 00 分至 59 分' : '含結束分鐘，至 ' + state.endTime + ':59'],
            ['篩選', '日期歸屬', overnight ? '跨夜，凌晨歸前一晚' : '自然日'],
            ['篩選', '日期', dates.length ? dates.join('、') : '全部'],
            ['篩選', '生效的搜尋條件', state.lastScopeOpts.keyword || '無'],
            ['篩選', '指定車號數', state.selectedPlates.size || '不限'],
            ['篩選', '排除車號數', state.excludedPlates.size],
            ['篩選', '共現條件', state.coTimeMin + ' 分鐘內、' + state.coDistMeter + ' 公尺內、至少 ' + state.coMinCars + ' 車'],
            ['篩選', '連拍去重', dedup ? '同車 ' + state.dedupSeconds + ' 秒內，距離 ≤ 40 公尺。缺座標時比對原始處所名稱' : '關閉'],
            ['核對', '條件未涵蓋', allRecords.length - before],
            ['核對', '符合條件（連拍去重前）', before],
            ['核對', '連拍合併', dedupRemoved],
            ['核對', '其中依同名處所合併', state.dedupNameOnlyRemoved],
            ['核對', '結果車號數', state.scopedVehicleSummaries.length],
            ['核對', '最終明細筆數', filteredRecords.length],
            ['限制', '位置', '鄰近補名僅供參考。示意連線不代表實際行駛路線。'],
            ['限制', '共現', '共現僅表示紀錄符合時空條件，無法單憑此認定同行。']
        ];
        return rows;
    }

    function appendAuditSheet(XLSX, wb, state, now) {
        const rows = [
            ['類別', '核對項目', '數值或條件'],
            ['報表', '產製時間（本機）', now.toLocaleString('zh-TW', { hour12: false })],
            ['報表', '程式版本', version],
            ['報表', '報表格式', '車行軌跡手帳 · 六表版 1'],
            ...auditRows(state)
        ];
        const sheet = XLSX.utils.aoa_to_sheet(rows);
        sheet['!cols'] = [{ wch: 12 }, { wch: 32 }, { wch: 76 }];
        XLSX.utils.book_append_sheet(wb, sheet, title);
    }

    function prepareSheets(XLSX, wb) {
        for (const name of wb.SheetNames) {
            const sheet = wb.Sheets[name];
            const range = XLSX.utils.decode_range(sheet['!ref']);
            if (range.e.c > 0 && range.e.r > 0) sheet['!autofilter'] = { ref: sheet['!ref'] };
            for (let c = 0; c <= range.e.c; c++) {
                const cell = sheet[XLSX.utils.encode_cell({ r: 0, c })];
                if (cell) cell.s = {
                    font: { bold: true, color: { rgb: 'FFFFFF' } },
                    fill: { fgColor: { rgb: '284964' } },
                    alignment: { vertical: 'center' }
                };
            }
            sheet['!rows'] = [{ hpt: 22 }];
        }
    }

    // 內建版本不輸出 !freeze。只處理本程式建立的活頁簿，不改寫匯入檔。
    function workbookBytes(XLSX, wb) {
        prepareSheets(XLSX, wb);
        const raw = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        const zip = XLSX.CFB.read(new Uint8Array(raw), { type: 'array' });
        const decoder = new TextDecoder();
        const encoder = new TextEncoder();
        const view = '<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
            '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>';
        for (let i = 1; i <= wb.SheetNames.length; i++) {
            const entry = XLSX.CFB.find(zip, '/xl/worksheets/sheet' + i + '.xml');
            const xml = decoder.decode(entry.content);
            const frozen = xml.replace('<sheetView workbookViewId="0"/>', view);
            if (frozen === xml) throw new Error('無法確認凍結窗格格式');
            entry.content = encoder.encode(frozen);
            entry.size = entry.content.length;
        }
        return XLSX.CFB.write(zip, { type: 'array', fileType: 'zip' });
    }

    function download(XLSX, wb, filename) {
        const data = new Uint8Array(workbookBytes(XLSX, wb));
        const url = URL.createObjectURL(new Blob([data], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    const api = { auditRows, timeLabel, appendAuditSheet, workbookBytes, download };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LPRReport = api;
})(typeof window !== 'undefined' ? window : globalThis);
