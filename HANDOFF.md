# HANDOFF

## 核心元資料 (Metadata)
- **Repository**：lianghao02/LPR-Track-Analyzer
- **Branch**：main
- **Commit SHA**：見最新 `git log -n 1`（本輪提交已同步至 `origin/main`）
- **Skill Version**：v1.0.0
- **Task Type**：HANDOFF
- **Local Path Hint**：`21_LPR-Track-Analyzer`

---

## 目前狀態
可交付（已上線至 GitHub Pages，並已彙整至 `13_Project-Hub` 公開展示站）。

## 本輪目標
強化「車行軌跡手帳（LPR Track Analyzer）」的車號歸併與多選分析工作流：
1. 底部時間軸改為「24H 直方圖 → 1. 時段 → 2. 日期」並於柱槽底色顯示各小時筆數。
2. 搜尋框支援多車號 OR 查詢、即時快速多選建議列與跨搜尋保留已選車號標籤。
3. 匯入解析統一正規化車號格式（歸併連字號有無／錯位、全形與空白異體，保留 `rawPlate`）。
4. 已選車號同步鎖定處所、共現、明細、24H 直方圖、日期列與匯出範圍（0 台已選時維持總覽全體車輛）。

## 基準與已確認事實 (Baseline & Confirmed Facts)
- **Git 現況**：`main...origin/main` 同步，初版 `3573c69` 已標記 `v1.0.0`。
- **線上部署**：GitHub Pages 已啟用（`https://lianghao02.github.io/LPR-Track-Analyzer/`），推送 `main` 後自動重新部署。
- **專案首頁**：已於 `13_Project-Hub`（`ea5d73d`）加入「車行軌跡手帳」卡片與 `1200×400` 橫幅插畫 `images/banner_LPR-Track-Analyzer.webp`。
- **敏感資料邊界**：程式碼、測試檔與文件中不含任何真實車牌、個人本機路徑或金鑰；`.gitignore` 已預設忽略 `*.xlsx`、`*.xls`、`*.csv`。

## 已完成 (Completed)
- **核心離線解析與分析引擎**（`js/parser.js`、`js/analyzer.js`）：
  - 支援 `.xlsx / .xls / .csv`（UTF-8／Big5 自動偵測）、民國年轉西元、經緯度反序自動修正、空白備註 35 公尺鄰近補名／座標歸群，以及 `normalizePlate` 車號異體正規化（保留 `rawPlate`）。
  - 支援 24H 跨午夜時段過濾、柱狀圖右拖同日／左拉跨夜與 Ctrl／按鈕任意多選小時、跨夜歸屬場次晚（`shiftDate`）、同車同點 15 秒去重、追加匯入完全去重、多車號 OR 搜尋、`includePlates` 範圍鎖定與 5 表 Excel 匯出（含原始車號溯源）。
- **互動地圖流向呈現**（`js/map.js`、`js/tiles.js`）：
  - 同車同向路段聚合並收斂沿線漏拍跳點（垂直偏差 ≤ 180m），以線寬（`2.2px–8.5px`）表達通行次數。
  - 去回程／多車共線採二次貝茲微弧分道，代表性方向箭頭依螢幕像素空間去重並於 `zoomend` 重算。
  - 多車交會點採「象牙白紙心＋多色外環印章」，單車標註起終點與順序；斷網自動降級至離線紙面座標模式。
- **A+B 混合版面、四階色階與多選連動**（`index.html`、`css/style.css`、`js/app.js`）：
  - 左側搜尋框支援多車號快速多選建議列與已選車號標籤列（跨搜尋保留）；選定車號同步鎖定處所、共現、明細、24H 直方圖與日期列，清空（0 台）即恢復總覽全體。
  - 底部時間軸展開順序為「24H 直方圖（底色槽附每小時筆數）→ 1. 時段 → 2. 日期」，可一鍵收折為 34px 摘要列。
  - 套用「深藍書脊頂列 × 冷霧藍控制區 × 暖亞麻底板 × 象牙白內容頁」四階明度，頂部統計列明示可點擊之 `已去重 N 筆` 膠囊。
- **文件、測試與發布**：完成 `README.md`、`.gitignore`、`tests/analyzer.test.js`（8 項測試，含車號歸併與多選範圍鎖定回歸測試）。

## 異動檔案 (Changed Files)
- 本輪修改：`index.html`、`css/style.css`、`js/parser.js`、`js/analyzer.js`、`js/app.js`、`tests/analyzer.test.js`、`HANDOFF.md`

## 刻意未修改 (Do Not Do / Deliberately Omitted)
- 不引入任何外部 CDN 或後端伺服器，維持雙擊 `index.html` 100% 本機離線可執行。
- 不在 `localStorage` 儲存任何車牌、檔名或座標（僅保存介面操作偏好）。
- 本次交接未異動 `13_Project-Hub`（該庫目前於 `4ca5a17` 維持乾淨狀態）。

## 尚未完成 (Remaining Work)
- **P1 (阻斷/必須)**：無。
- **P2 (重要/當次)**：無。
- **P3 (改善建議/暫緩)**：已收斂功能；若後續升版發布新 Tag，記得同步更新 `13_Project-Hub/data/projects.json` 版本號並執行 `python scripts/sync_projects.py --mode fallback`。

## 驗證結果 (Validation)
### 已執行測試與結果
- **JS 語法檢查**：`node --check js/parser.js && node --check js/analyzer.js && node --check js/map.js && node --check js/tiles.js && node --check js/app.js`（通過）。
- **單元測試**：`node --test tests/analyzer.test.js` 合成資料 7/7 通過（實檔測試 1 項未設環境變數時自動略過）。
- **瀏覽器視覺與互動實測（`1440×900`）**：驗證車號異體歸併、底部順序（直方圖 → 時段 → 日期）與 24H 柱槽數字間距、搜尋多車號快速多選與跨搜尋保留、選定車號連動處所／共現／明細／直方圖／日期及清空恢復全覽，全程 0 Console／Page 錯誤。
- **敏感資料掃描**：全專案正則檢查無真實車牌、個人本機路徑或金鑰（通過）。

### 尚未驗證項目
- `55f7468`（`fix: 補齊拖放覆蓋確認與匯入鎖定載入遮罩防呆`）為後續新增提交，本輪僅建立交接檔未重跑該提交之專屬互動測試。

### 已知風險 (Known Risks)
- 實體斷網或內網防火牆阻擋外部圖磚時，地圖會自動切換為離線紙面座標模式（非程式錯誤，屬預期降級行為）。

## Git 狀態
- Commit：本輪已提交（直方圖數值／順序調整、搜尋車號多選、車號異體歸併與選定車號跨分頁連動）
- Push：是（已推送至 `origin/main`）
- Working Tree：Clean
- Branch：main

## 下一步建議動作 (Next Recommended Action)
另開新對話接手後續需求即可；接手時依最小讀取順序先讀本檔與最新 `git log -n 3`。

## 發布狀態 (Release Status)
可發布（`v1.0.0` 與 GitHub Pages 已上線）。
