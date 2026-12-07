/* 車行軌跡手帳 — 核心解析與分析單元測試 (Node.js 內建 test runner) */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Parser = require('../js/parser.js');
const Analyzer = require('../js/analyzer.js');

test('parseDateTime 可正確解析民國年並轉換西元與分秒', () => {
    const dt = Parser.parseDateTime('115/12/01 11:04:28');
    assert.ok(dt);
    assert.equal(dt.adYear, 2026);
    assert.equal(dt.rocYear, 115);
    assert.equal(dt.isoDate, '2026-12-01');
    assert.equal(dt.rocDateTime, '115/12/01 11:04:28');
    assert.equal(dt.hour, 11);
    assert.equal(dt.minute, 4);
    assert.equal(dt.second, 28);
});

test('parseCoords 可解析括號座標並修正經緯度寫反', () => {
    const c1 = Parser.parseCoords('(22.990076,120.17882)');
    assert.deepEqual(c1, { lat: 22.990076, lng: 120.17882 });

    const c2 = Parser.parseCoords('(120.17882, 22.990076)');
    assert.deepEqual(c2, { lat: 22.990076, lng: 120.17882 });
});

test('isMinuteInWindow 支援跨午夜與一般時段', () => {
    assert.equal(Analyzer.isMinuteInWindow(22 * 60, 22 * 60, 3 * 60), true);
    assert.equal(Analyzer.isMinuteInWindow(23 * 60 + 59, 22 * 60, 3 * 60), true);
    assert.equal(Analyzer.isMinuteInWindow(0, 22 * 60, 3 * 60), true);
    assert.equal(Analyzer.isMinuteInWindow(3 * 60 + 0.5, 22 * 60, 3 * 60), true);
    assert.equal(Analyzer.isMinuteInWindow(3 * 60 + 1, 22 * 60, 3 * 60), false);
    assert.equal(Analyzer.isMinuteInWindow(12 * 60, 22 * 60, 3 * 60), false);

    assert.equal(Analyzer.isMinuteInWindow(6 * 60, 6 * 60, 18 * 60), true);
    assert.equal(Analyzer.isMinuteInWindow(18 * 60, 6 * 60, 18 * 60), true);
    assert.equal(Analyzer.isMinuteInWindow(21 * 60, 6 * 60, 18 * 60), false);
});

test('同車同處所短時間去重、共現偵測與伴隨車組排行正確運作', () => {
    const rows = [
        ['編號', '車號', '時間', '來源', '備註', '經緯度'],
        [1, 'AAA1111', '115/12/01 23:10:00', '臺南市', '永康區永安路與仁愛街口', '(23.049232,120.2415)'],
        [2, 'AAA1111', '115/12/01 23:10:05', '臺南市', '永康區永安路與仁愛街口', '(23.049232,120.2415)'],
        [3, 'BBB2222', '115/12/01 23:12:30', '臺南市', '永康區永安路與仁愛街口', '(23.049244,120.241516)'],
        [4, 'AAA1111', '115/12/02 00:20:00', '臺南市', '安南區長和路、慶和路口', '(23.055897,120.23494)'],
        [5, 'BBB2222', '115/12/02 00:23:00', '臺南市', '安南區長和路、慶和路口', '(23.055897,120.23494)'],
        [6, 'CCC3333', '115/12/01 11:00:00', '臺南市', '中西區永華路與海安路口', '(22.98775,120.19492)']
    ];
    const parsed = Parser.parseRows(rows, 'sample.csv');
    Parser.enrichMissingRemarks(parsed.records);
    assert.equal(parsed.records.length, 6);

    const opts = { startTime: '22:00', endTime: '03:00', enableDedup: true, dedupSeconds: 15 };
    const filtered = Analyzer.filterRecords(parsed.records, opts);
    assert.equal(filtered.removed, 1);
    assert.equal(filtered.records.length, 4);

    const colorMap = Analyzer.assignPlateColors(parsed.records);
    const co = Analyzer.detectCooccurrences(filtered.records, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap);
    assert.equal(co.length, 2);

    const pairs = Analyzer.summarizeCooccurPairs(co, colorMap, opts);
    assert.equal(pairs.length, 1);
    assert.deepEqual(pairs[0].plates, ['AAA1111', 'BBB2222']);
    assert.equal(pairs[0].eventCount, 2);
    assert.equal(pairs[0].placeCount, 2);
    assert.equal(pairs[0].dayCount, 1); // 兩次皆落在 12/01 夜
    assert.equal(pairs[0].dayUnit, '晚');
});

test('跨午夜歸屬場次日、單晚晚數計算與追加匯入去重正確運作', () => {
    const rows = [
        ['編號', '車號', '時間', '來源', '備註', '經緯度'],
        [1, 'AAA1111', '115/12/01 22:30:00', '臺南市', '點A', '(23.04,120.24)'],
        [2, 'AAA1111', '115/12/02 01:15:00', '臺南市', '點B', '(23.05,120.25)'],
        [3, 'AAA1111', '115/12/02 22:45:00', '臺南市', '點C', '(23.06,120.26)'],
        [4, 'BBB2222', '115/12/01 07:30:00', '臺南市', '點D', '(23.07,120.27)']
    ];
    const parsed = Parser.parseRows(rows, 'shift.csv');
    Parser.enrichMissingRemarks(parsed.records);

    const opts = { startTime: '22:00', endTime: '03:00', enableDedup: false };
    const night1 = Analyzer.filterRecords(parsed.records, { ...opts, selectedDays: new Set(['2026-12-01']) });
    assert.equal(night1.records.length, 2);

    // 單晚統計應為 1 晚（而非自然日 2 天）
    const colorMap = Analyzer.assignPlateColors(parsed.records);
    const summary = Analyzer.summarizeByVehicle(night1.records, colorMap, 'count', opts);
    assert.equal(summary.length, 1);
    assert.equal(summary[0].days, 1);
    assert.equal(summary[0].dayUnit, '晚');

    // Ctrl 多選不連續小時（07時 + 22時）
    const custom = Analyzer.filterRecords(parsed.records, {
        selectedHours: new Set([7, 22]),
        enableDedup: false
    });
    assert.equal(custom.records.length, 3);

    // 追加同一檔案時自動去除完全重複列
    const merged = Analyzer.mergeUniqueRecords(parsed.records, parsed.records);
    assert.equal(merged.records.length, 4);
    assert.equal(merged.added, 0);
    assert.equal(merged.duplicatesSkipped, 4);
});

test('以本機 xlsx.bundle.js 驗證環境變數指定之範例報表（未指定則略過）', (t) => {
    const samplePath = process.env.LPR_SAMPLE_XLSX;
    if (!samplePath || !fs.existsSync(samplePath)) {
        t.skip('未設定環境變數 LPR_SAMPLE_XLSX，略過外部報表實測');
        return;
    }

    const bundlePath = path.join(__dirname, '..', 'vendor', 'xlsx', 'xlsx.bundle.js');
    const ctx = { window: {}, self: {}, console, Uint8Array, ArrayBuffer, DataView, Buffer };
    ctx.window = ctx;
    ctx.self = ctx;
    vm.runInNewContext(fs.readFileSync(bundlePath, 'utf8'), ctx);

    const wb = ctx.XLSX.read(fs.readFileSync(samplePath), { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = ctx.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });

    const parsed = Parser.parseRows(rows, path.basename(samplePath));
    Parser.enrichMissingRemarks(parsed.records);
    assert.equal(parsed.skipped, 0);
    assert.equal(parsed.records.length, rows.length - 1);

    const colorMap = Analyzer.assignPlateColors(parsed.records);
    const opts = { startTime: '22:00', endTime: '03:00', enableDedup: true, dedupSeconds: 15 };
    const filtered = Analyzer.filterRecords(parsed.records, opts);
    const vehicles = Analyzer.summarizeByVehicle(filtered.records, colorMap, 'count', opts);
    const cooccur = Analyzer.detectCooccurrences(filtered.records, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap);
    const pairs = Analyzer.summarizeCooccurPairs(cooccur, colorMap, opts);

    assert.ok(filtered.records.length > 0);
    assert.ok(vehicles.length > 0);
    console.log(`[真實報表 22:00-03:00] 符合=${filtered.records.length}, 車數=${vehicles.length}, 共現=${cooccur.length}, 伴隨車組=${pairs.length}`);
    console.log('Top 3 伴隨車組:', pairs.slice(0, 3).map((p) => `${p.plates.join('+')}(${p.eventCount}次/${p.placeCount}處/${p.dayCount}${p.dayUnit})`).join(' | '));
});
