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

test('車號正規化可歸併連字號異體、全形與空白並保留原始車號', () => {
    assert.equal(Parser.normalizePlate('AAA-1111'), 'AAA1111');
    assert.equal(Parser.normalizePlate('AAA111-1'), 'AAA1111');
    assert.equal(Parser.normalizePlate('aaa 1111'), 'AAA1111');
    assert.equal(Parser.normalizePlate('ａａａ－１１１１'), 'AAA1111');
    assert.equal(Parser.normalizePlate('BB-2222'), 'BB2222');
    assert.equal(Parser.normalizePlate('BB2222'), 'BB2222');

    const rows = [
        ['編號', '車號', '時間', '來源', '備註', '經緯度'],
        [1, 'AAA-1111', '115/12/01 21:00:00', '高雄市', '點A交流道', '(22.85,120.26)'],
        [2, 'AAA111-1', '115/12/01 21:00:05', '嘉義縣', '點A交流道', '(22.85,120.26)'],
        [3, 'AAA1111', '115/12/01 09:15:00', '臺南市', '點B路口', '(23.00,120.22)'],
        [4, 'BB-2222', '115/12/01 10:00:00', '高雄市', '點C路口', '(22.63,120.30)'],
        [5, 'BB2222', '115/12/01 07:30:00', '臺南市', '點D路段', '(23.10,120.35)']
    ];
    const parsed = Parser.parseRows(rows, 'variants.csv');
    Parser.enrichMissingRemarks(parsed.records);

    // 原始車號保留，標準車號已統一
    assert.equal(parsed.records[0].plate, 'AAA1111');
    assert.equal(parsed.records[0].rawPlate, 'AAA-1111');
    assert.equal(parsed.records[1].plate, 'AAA1111');
    assert.equal(parsed.records[1].rawPlate, 'AAA111-1');

    // 同車同處所 15 秒去重應在歸併後生效（AAA-1111 與 AAA111-1 於 5 秒內同點）
    const allDay = Analyzer.filterRecords(parsed.records, {
        startTime: '00:00',
        endTime: '23:59',
        enableDedup: true,
        dedupSeconds: 15
    });
    assert.equal(allDay.removed, 1);
    assert.equal(allDay.records.length, 4);

    const colorMap = Analyzer.assignPlateColors(parsed.records);
    const vehicles = Analyzer.summarizeByVehicle(allDay.records, colorMap, 'plate', {
        startTime: '00:00',
        endTime: '23:59'
    });
    assert.equal(vehicles.length, 2);
    assert.deepEqual(vehicles.map((v) => v.plate), ['AAA1111', 'BB2222']);
    assert.equal(vehicles[0].count, 2);
    assert.equal(vehicles[1].count, 2);
});

test('多車號關鍵字 OR 查詢與 includePlates 範圍鎖定（處所／共現／明細／直方圖）', () => {
    const rows = [
        ['編號', '車號', '時間', '來源', '備註', '經緯度'],
        [1, 'AAA-1111', '115/12/01 22:10:00', '臺南市', '永康區永安路口', '(23.049,120.241)'],
        [2, 'BB-2222', '115/12/01 22:12:00', '臺南市', '永康區永安路口', '(23.049,120.241)'],
        [3, 'CCC-3333', '115/12/01 22:13:00', '臺南市', '永康區永安路口', '(23.049,120.241)'],
        [4, 'CCC3333', '115/12/01 23:20:00', '臺南市', '新化區忠孝路口', '(23.035,120.308)']
    ];
    const parsed = Parser.parseRows(rows, 'scope.csv');
    Parser.enrichMissingRemarks(parsed.records);
    const colorMap = Analyzer.assignPlateColors(parsed.records);

    // 空白分隔多車號（含連字號）自動以 OR 聯集命中
    const multiKw = Analyzer.filterRecords(parsed.records, {
        startTime: '00:00',
        endTime: '23:59',
        keyword: 'AAA-1111 BB2222',
        enableDedup: false
    });
    assert.equal(multiKw.records.length, 2);
    assert.deepEqual(multiKw.records.map((r) => r.plate).sort(), ['AAA1111', 'BB2222']);

    // 空白分隔中文處所維持 AND
    const placeAnd = Analyzer.filterRecords(parsed.records, {
        startTime: '00:00',
        endTime: '23:59',
        keyword: '新化區 忠孝路',
        enableDedup: false
    });
    assert.equal(placeAnd.records.length, 1);
    assert.equal(placeAnd.records[0].plate, 'CCC3333');

    // includePlates 鎖定選定車號：共現與處所僅出現已選的 2 車，不混入 CCC3333
    const scoped = Analyzer.filterRecords(parsed.records, {
        startTime: '00:00',
        endTime: '23:59',
        includePlates: new Set(['AAA1111', 'BB2222']),
        enableDedup: false
    });
    assert.equal(scoped.records.length, 2);

    const hotspots = Analyzer.summarizeHotspots(scoped.records, colorMap, 'vehicles', {
        startTime: '00:00',
        endTime: '23:59'
    });
    assert.equal(hotspots.length, 1);
    assert.equal(hotspots[0].vehicleCount, 2);
    assert.deepEqual(hotspots[0].vehicles.map((v) => v.plate).sort(), ['AAA1111', 'BB2222']);

    const co = Analyzer.detectCooccurrences(scoped.records, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap);
    assert.equal(co.length, 1);
    assert.deepEqual(co[0].plates.slice().sort(), ['AAA1111', 'BB2222']);

    const hourly = Analyzer.computeHourlyDistribution(scoped.records);
    assert.equal(hourly[22].count, 2);
    assert.equal(hourly[23].count, 0);
});

test('C 回歸：批次載入與不同順序追加去重一致，並保留來源、原車號差異與來源追溯', () => {
    const rowX = [1, 'AAA-1111', '115/12/01 22:10:00', '臺南市', '點A', '(23.0400,120.2400)'];
    const rowY = [2, 'BBB-2222', '115/12/01 22:15:00', '臺南市', '點B', '(23.0500,120.2500)'];
    const header = ['編號', '車號', '時間', '來源', '備註', '經緯度'];

    const fileA = Parser.parseRows([header, rowX], 'fileA.xlsx', 'Sheet1').records;
    const fileB = Parser.parseRows([header, rowX, rowY], 'fileB.xlsx', 'Sheet1').records;

    // 來源追溯欄位
    assert.equal(fileA[0].fileName, 'fileA.xlsx');
    assert.equal(fileA[0].sheetName, 'Sheet1');
    assert.equal(fileA[0].sourceRow, 2);

    // 一次全選 vs 甲→乙 vs 乙→甲，結果集合一致
    const batch = Analyzer.mergeUniqueRecords([], [...fileA, ...fileB]);
    const ab = Analyzer.mergeUniqueRecords(Analyzer.mergeUniqueRecords([], fileA).records, fileB);
    const ba = Analyzer.mergeUniqueRecords(Analyzer.mergeUniqueRecords([], fileB).records, fileA);

    assert.equal(batch.records.length, 2);
    assert.equal(batch.duplicatesSkipped, 1);
    assert.equal(ab.records.length, 2);
    assert.equal(ba.records.length, 2);
    assert.deepEqual(
        batch.records.map((r) => `${r.rawPlate}|${r.timestamp}|${r.source}|${r.rawRemark}`),
        ab.records.map((r) => `${r.rawPlate}|${r.timestamp}|${r.source}|${r.rawRemark}`)
    );
    assert.deepEqual(
        batch.records.map((r) => `${r.rawPlate}|${r.timestamp}|${r.source}|${r.rawRemark}`),
        ba.records.map((r) => `${r.rawPlate}|${r.timestamp}|${r.source}|${r.rawRemark}`)
    );

    // 檔內重複與重加同檔皆不膨脹
    const dupInside = Parser.parseRows([header, rowX, rowX, rowY], 'dup.xlsx', 'Sheet1').records;
    const firstLoad = Analyzer.mergeUniqueRecords([], dupInside);
    assert.equal(firstLoad.records.length, 2);
    assert.equal(firstLoad.duplicatesSkipped, 1);
    const reloadSame = Analyzer.mergeUniqueRecords(firstLoad.records, dupInside);
    assert.equal(reloadSame.records.length, 2);
    assert.equal(reloadSame.added, 0);

    // 同檔名不同內容保留兩筆
    const sameName1 = Parser.parseRows([header, rowX], 'report.xlsx', 'Sheet1').records;
    const sameName2 = Parser.parseRows([header, rowY], 'report.xlsx', 'Sheet1').records;
    const sameNameMerged = Analyzer.mergeUniqueRecords(
        Analyzer.mergeUniqueRecords([], sameName1).records,
        sameName2
    );
    assert.equal(sameNameMerged.records.length, 2);

    // 僅來源不同保留兩筆
    const rowDiffSource = [3, 'AAA-1111', '115/12/01 22:10:00', '高雄市', '點A', '(23.0400,120.2400)'];
    const diffSrcRecs = Parser.parseRows([header, rowX, rowDiffSource], 'src.xlsx', 'Sheet1').records;
    assert.equal(Analyzer.mergeUniqueRecords([], diffSrcRecs).records.length, 2);

    // 僅原車號寫法不同保留兩筆且保留原始寫法
    const rowDiffRawPlate = [4, 'aaa1111', '115/12/01 22:10:00', '臺南市', '點A', '(23.0400,120.2400)'];
    const diffPlateRecs = Parser.parseRows([header, rowX, rowDiffRawPlate], 'plate.xlsx', 'Sheet1').records;
    assert.equal(diffPlateRecs[1].rawPlate, 'aaa1111');
    assert.equal(diffPlateRecs[1].plate, 'AAA1111');
    assert.equal(Analyzer.mergeUniqueRecords([], diffPlateRecs).records.length, 2);
});

test('D 回歸：連拍去重於有座標時依實際距離判定，同名遠點與無位置皆不誤併', () => {
    const header = ['編號', '車號', '時間', '來源', '備註', '經緯度'];
    const rows = [
        header,
        // 同車同名、間隔 1 秒、相距約 222 公尺（> 100m）→ 不得去重、處所亦應拆群且不取無實點中間座標
        [1, 'AAA1111', '115/12/01 22:10:00', '臺南市', '同名路口', '(23.000000,120.200000)'],
        [2, 'AAA1111', '115/12/01 22:10:01', '臺南市', '同名路口', '(23.002000,120.200000)'],
        // 同車雙無備註且無座標（未知位置）、間隔 3 秒 → 保留 2 筆
        [3, 'BBB2222', '115/12/01 22:12:00', '臺南市', '', ''],
        [4, 'BBB2222', '115/12/01 22:12:03', '臺南市', '', ''],
        // 同車異名、相距約 22 公尺（<= 40m）、間隔 5 秒 → 去重為 1 筆
        [5, 'CCC3333', '115/12/01 22:14:00', '臺南市', '路口甲', '(23.010000,120.210000)'],
        [6, 'CCC3333', '115/12/01 22:14:05', '臺南市', '路口乙', '(23.010200,120.210000)'],
        // 同車異名、相距約 67 公尺（> 40m）、間隔 5 秒 → 保留 2 筆
        [7, 'DDD4444', '115/12/01 22:16:00', '臺南市', '路口丙', '(23.020000,120.220000)'],
        [8, 'DDD4444', '115/12/01 22:16:05', '臺南市', '路口丁', '(23.020600,120.220000)'],
        // 邊界測試：15 秒內去重、16 秒外保留
        [9, 'EEE5555', '115/12/01 22:20:00', '臺南市', '邊界路口', '(23.030000,120.230000)'],
        [10, 'EEE5555', '115/12/01 22:20:15', '臺南市', '邊界路口', '(23.030000,120.230000)'],
        [11, 'EEE5555', '115/12/01 22:20:31', '臺南市', '邊界路口', '(23.030000,120.230000)'],
        // 35 公尺補名測試（距離約 22m）
        [12, 'FFF6666', '115/12/01 22:30:00', '臺南市', '', '(23.030200,120.230000)']
    ];

    const parsed = Parser.parseRows(rows, 'dedup.xlsx');
    Parser.enrichMissingRemarks(parsed.records);

    const filtered = Analyzer.filterRecords(parsed.records, {
        startTime: '22:00',
        endTime: '23:59',
        enableDedup: true,
        dedupSeconds: 15
    });

    const countOf = (plate) => filtered.records.filter((r) => r.plate === plate).length;
    assert.equal(countOf('AAA1111'), 2);
    assert.equal(countOf('BBB2222'), 2);
    assert.equal(countOf('CCC3333'), 1);
    assert.equal(countOf('DDD4444'), 2);
    assert.equal(countOf('EEE5555'), 2);
    assert.equal(filtered.removed, 2);

    // 同名遠點在處所彙總中分為兩處，且代表座標為實際出現座標
    const colorMap = Analyzer.assignPlateColors(parsed.records);
    const aaaSpots = Analyzer.summarizeHotspots(
        filtered.records.filter((r) => r.plate === 'AAA1111'),
        colorMap
    );
    assert.equal(aaaSpots.length, 2);
    assert.deepEqual(aaaSpots.map((s) => s.lat).sort((a, b) => a - b), [23.0, 23.002]);

    // 35 公尺補名保留顯示名稱，但不與原始處所強制共用 N: 鍵
    const nearRec = parsed.records.find((r) => r.plate === 'FFF6666');
    const origRec = parsed.records.find((r) => r.plate === 'EEE5555');
    assert.match(nearRec.placeName, /邊界路口（鄰近處所參考名稱）/);
    assert.notEqual(nearRec.placeKey, origRec.placeKey);
});

test('E 回歸：共現拒絕空位置與同名遠點，伴隨車組逐對查核直接證據且不放寬距離門檻', () => {
    const header = ['編號', '車號', '時間', '來源', '備註', '經緯度'];
    const colorMap = new Map();

    // 1. 兩車位置皆空 → 不得共現
    const emptyLoc = Parser.parseRows([
        header,
        [1, 'AAA1111', '115/12/01 22:00:00', '臺南市', '', ''],
        [2, 'BBB2222', '115/12/01 22:02:00', '臺南市', '', '']
    ], 'e1.csv').records;
    Parser.enrichMissingRemarks(emptyLoc);
    assert.equal(Analyzer.detectCooccurrences(emptyLoc, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap).length, 0);

    // 2. 同名遠點（相距 ~222m > 100m）→ 不得共現
    const sameNameFar = Parser.parseRows([
        header,
        [1, 'AAA1111', '115/12/01 22:00:00', '臺南市', '同路口名', '(23.000000,120.200000)'],
        [2, 'BBB2222', '115/12/01 22:02:00', '臺南市', '同路口名', '(23.002000,120.200000)']
    ], 'e2.csv').records;
    Parser.enrichMissingRemarks(sameNameFar);
    assert.equal(Analyzer.detectCooccurrences(sameNameFar, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap).length, 0);

    // 3. 串鏈案例：甲 22:00、乙 22:09、丙 22:18（10 分窗）→ 僅計甲乙、乙丙，不得計甲丙
    const chain = Parser.parseRows([
        header,
        [1, 'AAA1111', '115/12/01 22:00:00', '臺南市', '同點', '(23.040000,120.240000)'],
        [2, 'BBB2222', '115/12/01 22:09:00', '臺南市', '同點', '(23.040000,120.240000)'],
        [3, 'CCC3333', '115/12/01 22:18:00', '臺南市', '同點', '(23.040000,120.240000)']
    ], 'e3.csv').records;
    Parser.enrichMissingRemarks(chain);
    const coChain = Analyzer.detectCooccurrences(chain, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap);
    const pairsChain = Analyzer.summarizeCooccurPairs(coChain, colorMap, { startTime: '22:00', endTime: '03:00' });
    assert.deepEqual(
        pairsChain.map((p) => p.key).sort(),
        ['AAA1111|BBB2222', 'BBB2222|CCC3333']
    );

    // 最少 3 車設定下，串鏈中沒有任一 10 分窗同時存在 3 車 → 0 件
    const coMin3 = Analyzer.detectCooccurrences(chain, { maxMinutes: 10, maxMeters: 100, minVehicles: 3 }, colorMap);
    assert.equal(coMin3.length, 0);

    // 4. 事件合併不得用 60m 下限放寬使用者的 20m 門檻（兩處相距 ~50m）
    const tightDist = Parser.parseRows([
        header,
        [1, 'AAA1111', '115/12/01 22:00:00', '臺南市', '南點', '(23.040000,120.240000)'],
        [2, 'BBB2222', '115/12/01 22:01:00', '臺南市', '南點', '(23.040000,120.240000)'],
        [3, 'CCC3333', '115/12/01 22:02:00', '臺南市', '北點', '(23.040450,120.240000)'],
        [4, 'DDD4444', '115/12/01 22:03:00', '臺南市', '北點', '(23.040450,120.240000)']
    ], 'e4.csv').records;
    Parser.enrichMissingRemarks(tightDist);
    const coTight = Analyzer.detectCooccurrences(tightDist, { maxMinutes: 10, maxMeters: 20, minVehicles: 2 }, colorMap);
    assert.equal(coTight.length, 2);

    // 5. 跨午夜、重複同車、邊界剛好 10 分鐘
    const boundary = Parser.parseRows([
        header,
        [1, 'AAA1111', '115/12/01 23:55:00', '臺南市', '午夜點', '(23.040000,120.240000)'],
        [2, 'AAA1111', '115/12/01 23:57:00', '臺南市', '午夜點', '(23.040000,120.240000)'],
        [3, 'BBB2222', '115/12/02 00:05:00', '臺南市', '午夜點', '(23.040000,120.240000)']
    ], 'e5.csv').records;
    Parser.enrichMissingRemarks(boundary);
    const coBoundary = Analyzer.detectCooccurrences(boundary, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap);
    assert.equal(coBoundary.length, 1);
    assert.deepEqual(coBoundary[0].plates.slice().sort(), ['AAA1111', 'BBB2222']);
});

test('F 回歸：英文欄序解析座標不衝突，且嚴格拒絕不存在之民國日期', () => {
    const rows1 = [
        ['plate', 'time', 'latitude', 'longitude'],
        ['AAA-1111', '113/02/29 22:00:00', 23.012345, 120.234567]
    ];
    const p1 = Parser.parseRows(rows1, 'en1.csv');
    assert.equal(p1.skipped, 0);
    assert.equal(p1.records.length, 1);
    assert.equal(p1.records[0].plate, 'AAA1111');
    assert.equal(p1.records[0].lat, 23.012345);
    assert.equal(p1.records[0].lng, 120.234567);

    // 交換欄序與經緯反序仍解析正確
    const rows2 = [
        ['longitude', 'latitude', 'time', 'plate'],
        [120.234567, 23.012345, '113/02/29 22:00:00', 'BBB-2222']
    ];
    const p2 = Parser.parseRows(rows2, 'en2.csv');
    assert.equal(p2.skipped, 0);
    assert.equal(p2.records.length, 1);
    assert.equal(p2.records[0].lat, 23.012345);
    assert.equal(p2.records[0].lng, 120.234567);

    // 日期合法性：拒絕 115/02/29（2026 非閏年）與 115/04/31，接受 113/02/29（2024 閏年）
    assert.equal(Parser.parseDateTime('115/02/29 22:00:00'), null);
    assert.equal(Parser.parseDateTime('115/04/31 22:00:00'), null);
    const leap = Parser.parseDateTime('113/02/29 22:00:00');
    assert.ok(leap);
    assert.equal(leap.adYear, 2024);
    assert.equal(leap.isoDate, '2024-02-29');
    assert.equal(leap.rocDate, '113/02/29');
    assert.equal(new Date(leap.timestamp).getMonth(), 1);
    assert.equal(new Date(leap.timestamp).getDate(), 29);

    const invalidRows = [
        ['編號', '車號', '時間', '來源', '備註', '經緯度'],
        [1, 'AAA1111', '115/02/29 22:00:00', '臺南市', '點A', '(23.01,120.21)'],
        [2, 'BBB2222', '115/04/31 22:00:00', '臺南市', '點B', '(23.01,120.21)'],
        [3, 'CCC3333', '113/02/29 22:00:00', '臺南市', '點C', '(23.01,120.21)']
    ];
    const pInvalid = Parser.parseRows(invalidRows, 'dates.csv');
    assert.equal(pInvalid.skipped, 2);
    assert.equal(pInvalid.records.length, 1);
});

test('核對紀錄分開保留匯入重複與連拍依據，且不改變最終筆數', () => {
    const rows = [
        ['車號', '時間', '備註', '經緯度'],
        ['示例甲', '115/12/01 22:01:00', '點一', '(23,120)'],
        ['示例甲', '115/12/01 22:01:00', '點一', '(23,120)'],
        ['示例甲', '115/12/01 22:01:15', '點一', '(23,120)'],
        ['示例甲', '115/12/01 22:01:14', '點一', ''],
        ['示例乙', '115/12/02 03:00:59', '點二', ''],
        ['示例乙', '115/12/02 03:01:00', '點二', '']
    ];
    const seen = [];
    const merged = Analyzer.mergeUniqueRecords([], Parser.parseRows(rows, 'sample.csv').records,
        (a, b) => seen.push([a.sourceRow, b.sourceRow]));
    assert.deepEqual(seen, [[2, 3]]);
    const records = Parser.enrichMissingRemarks(merged.records);
    const burst = [];
    const opts = { startTime: '22:00', endTime: '03:00', enableDedup: true, dedupSeconds: 15 };
    const result = Analyzer.filterRecords(records, {
        ...opts, onDuplicate: (a, b, byName) => burst.push([a.sourceRow, b.sourceRow, byName])
    });
    assert.deepEqual(result, Analyzer.filterRecords(records, opts));
    assert.deepEqual(burst, [[2, 5, true], [2, 4, false]]);
    assert.equal(result.records.length, 2);
    assert.equal(result.records[1].timeStr, '03:00:59');

    // 跨檔追加時，若後匯入檔成為穩定代表列，onDuplicate 仍須以實際保留列為比對列
    const crossHeader = ['車號', '時間', '來源', '備註', '經緯度'];
    const crossRow = ['AAA1111', '115/12/01 22:10:00', '臺南市', '點A', '(23.04,120.24)'];
    const recB = Parser.parseRows([crossHeader, crossRow], 'fileB.xlsx', 'Sheet1').records;
    const recA = Parser.parseRows([crossHeader, crossRow], 'fileA.xlsx', 'Sheet1').records;
    const crossSeen = [];
    const crossMerged = Analyzer.mergeUniqueRecords(recB, recA, (kept, dup) => crossSeen.push([kept.fileName, dup.fileName]));
    assert.equal(crossMerged.records[0].fileName, 'fileA.xlsx');
    assert.deepEqual(crossSeen, [['fileA.xlsx', 'fileB.xlsx']]);
});

test('分析條件與核對表保留自選小時和實際搜尋範圍，六表寫入凍結窗格及自動篩選', () => {
    const Report = require('../js/report.js');
    const ctx = { Uint8Array, ArrayBuffer, DataView, Buffer };
    ctx.window = ctx;
    ctx.self = ctx;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../vendor/xlsx/xlsx.bundle.js'), 'utf8'), ctx);
    const X = ctx.XLSX;
    const wb = X.utils.book_new();
    const records = [{ rocDateTime: '115/12/01 09:00:00', lat: null, hasOriginalRemark: false }];
    const state = {
        selectedHours: new Set([22, 9]), selectedDays: new Set(['2026-12-01']),
        selectedPlates: new Set(), excludedPlates: new Set(), lastScopeOpts: { keyword: '' },
        keyword: '僅供搜尋候選', fileNames: ['sample.csv'], allRecords: records, filteredRecords: records,
        importStats: { totalRead: 2, skipped: 0, importDuplicates: 1 },
        dedupRemoved: 0, dedupNameOnlyRemoved: 0, scopedVehicleSummaries: [{}],
        coTimeMin: 10, coDistMeter: 100, coMinCars: 2
    };
    Report.appendAuditSheet(X, wb, state, new Date());
    for (let i = 1; i < 6; i++) {
        X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['欄位', '筆數'], ['範例', 1]]), '測試' + i);
    }
    const bytes = Report.workbookBytes(X, wb);
    const zip = X.CFB.read(bytes, { type: 'array' });
    const roundTrip = X.read(bytes, { type: 'array' });
    assert.equal(roundTrip.SheetNames[0], '分析條件與資料核對');
    const rows = X.utils.sheet_to_json(roundTrip.Sheets[roundTrip.SheetNames[0]], { header: 1 });
    const values = new Map(rows.map(([, key, val]) => [key, val]));
    const version = 'v' + fs.readFileSync(path.join(__dirname, '../version.txt'), 'utf8').trim();
    assert.equal(values.get('程式版本'), version);
    assert.ok(fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').includes('車行軌跡手帳 ' + version));
    assert.equal(values.get('最終明細筆數'), 1);
    assert.equal(values.get('時段'), '09 時、22 時');
    assert.equal(values.get('生效的搜尋條件'), '無');
    for (let i = 1; i <= 6; i++) {
        const entry = X.CFB.find(zip, '/xl/worksheets/sheet' + i + '.xml');
        const xml = new TextDecoder().decode(entry.content);
        assert.match(xml, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/);
        assert.match(xml, /<autoFilter ref="A1:/);
    }
});

test('以本機 xlsx.bundle.js 驗證環境變數指定之範例報表（未指定則略過）', async (t) => {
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

    const fileBuf = fs.readFileSync(samplePath);
    const parsedByFile = await Parser.parseFile({
        name: path.basename(samplePath),
        arrayBuffer: async () => fileBuf.buffer.slice(fileBuf.byteOffset, fileBuf.byteOffset + fileBuf.byteLength)
    }, ctx.XLSX);
    assert.equal(parsedByFile.skipped, parsed.skipped);
    assert.equal(parsedByFile.records.length, parsed.records.length);

    const colorMap = Analyzer.assignPlateColors(parsed.records);
    const opts = { startTime: '22:00', endTime: '03:00', enableDedup: true, dedupSeconds: 15 };
    const filtered = Analyzer.filterRecords(parsed.records, opts);
    const vehicles = Analyzer.summarizeByVehicle(filtered.records, colorMap, 'count', opts);
    const cooccur = Analyzer.detectCooccurrences(filtered.records, { maxMinutes: 10, maxMeters: 100, minVehicles: 2 }, colorMap);
    const pairs = Analyzer.summarizeCooccurPairs(cooccur, colorMap, opts);

    assert.ok(filtered.records.length > 0);
    assert.ok(vehicles.length > 0);
    assert.ok(Array.isArray(cooccur));
    assert.ok(Array.isArray(pairs));
});
