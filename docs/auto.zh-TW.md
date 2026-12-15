# 自動剪輯短片

在既有專案的聊天區選「自動剪輯」，確認要用的引擎、模式與預算後啟動。每次都會建立獨立專案。編輯器使用已儲存的專案。啟動後即使離開頁面，工作仍由本機伺服器執行。回到原專案可以繼續看進度。伺服器同時處理一件自動剪輯工作。

| 模式 | 適用情況 | 送給模型的資料 |
| --- | --- | --- |
| 新剪 | 從素材產生新的 9:16 短片 | 需求、編號縮圖、欄位限制 |
| 重製 | 保留鏡頭、原聲字幕與混音，改寫標題或通知 | 可改欄位、截短的原聲字幕與上一版決策摘要 |
| 修正文字 | 只需要依照明確意見修正文案 | 同上，預設改用費率較低的修正模型 |

新剪的三種版型是旅遊手札（diary）、觀景窗（film）與雜誌（editorial）。素材太少、取樣片段過短或不適合直式畫面時，可以縮短片長或改選其他來源。新剪以畫面選鏡及配樂為主，沒有自動逐字聽打。需要保留訪談逐字稿時，先建立帶有同步字幕的剪輯，再使用重製。

## 從命令列執行

在 Tellcut 目錄中執行。請將檔名與專案名稱代換成自己的。省略 `--id` 會自動取新名稱。指令預設執行全片檢查、匯出與驗片。

```sh
npm run tellcut -- auto --id trip01 --input ../footage/trip01 --style diary --duration 96 --aspect 9:16 --engine codex --model gpt-6.3-astra --library personal --auto-check --auto-render --brief "從早餐到晚上的街頭演奏，邀請觀眾點開長片" --budget-usd 1.5 --token-budget 100000 --retries 1 --output ../exports/trip01.mp4
npm run tellcut -- auto --source-project trip01 --id trip02 --style editorial --memory trip01
npm run tellcut -- auto --remake trip01 --id trip03 --brief "保留原聲，重寫開頭和結尾"
npm run tellcut -- auto --fix trip03 --id trip04 --brief "第一章只寫早餐，末章再提街頭吉他手"
npm run tokens -- trip04
npm run tokens -- --all
```

- `--input` 接受本機檔案或資料夾，可重複指定。`--source-project` 會使用原專案中的影片和相片重新選鏡。模型會收到本機產生的縮圖。使用有權交由選定引擎處理的素材與專案。
- `--remake` 與 `--fix` 都直接套用舊時間軸，以原始素材重新渲染。可處理標題、通知、內建自動剪輯的章節疊字，會略過原聲字幕。自訂效果若沒有可改寫欄位會提示改用新剪。只使用信任的本機專案及積木。
- 新剪的手札、觀景窗、雜誌預設依序使用《雨停的車窗》、《麵粉小步舞》、《南風放克》。海岸題材可在剪輯腳本用 `c.score('coast-nylon')` 選《港灣午後》。如有符合的個人配樂，仍優先採用並套用柔和模式。重製則沿用原專案的音色。
- 積木庫新加入的共用音效預設用柔和版。選取音效後，可把音色切回 `classic`，或在 `soft` 模式選第 1 到 16 種演奏變化。既有時間軸不會自動換聲。腳本用 `c.sfx('common.shutter', { texture: 'soft', take: 3 })`，舊配樂可用 `c.score('pluck', { tone: 'soft' })`。
- `--library personal` 預設開啟。重製時匯入原片對應的個人積木，新片會搜尋外觀標籤符合版型的個人配樂，否則使用版型內建的樂譜。`--library project` 讓重製沿用專案現存副本。
- `--memory` 只讀指定自動剪輯專案中的精簡決策。重製預設讀上一版。歷次聊天和工具記錄不會跟著傳給模型。相同路徑、檔案大小、修改時間與取樣規則的素材可重用 `.cache/auto-sheets` 的縮圖。
- `--layout trip01 --id trip05` 只在本機重新調整章節疊字，模型用量為零。若末鏡不小心拍到原片片尾圖卡，可加 `--shift-last -1.8`，把末鏡取材點提早 1.8 秒。鏡頭長度不變。人臉偵測需要可用的本機模型，會在自動章節文字的上下兩個位置中選較少遮擋的位置，仍建議看過預覽。
- 指定 `--draft-only` 先完成剪輯與檢查。之後可以 `npm run tellcut -- auto --resume trip01` 只在本機匯出，適用於已檢查且時間軸沒改動的專案。續跑不會重新呼叫模型。專案還在執行時不能重複啟動。
- 影片預設匯出至新專案的 `exports/`。另選 `--output` 會儲存一份經 SHA-256 核對的檔案，已有同名檔案時會停止。保留原始素材路徑以便日後編輯。

## 預算、修正與用量

Codex 預設以獨立的非互動工作階段呼叫 GPT-6.3 Astra。格式或可修正的文案錯誤才追加請求，預設使用 GPT-6.1 Terra。用 `--repair-model` 可指定其他已知費率的模型。`--engine claude` 使用 Claude Code，需要先在本機安裝並登入。每次送出前會預留輸入、圖片和輸出額度。模型在完成回應後回報實際用量，單次回應可能超過預留值。超支或缺少費用記錄會停止後續模型請求。`--retries 0` 關閉自動修正，最多可設 3 次。預算按單一工作計算，手動另開的修正工作有自己的預算。

用 `npm run --silent tellcut -- auto … --json` 串接其他程式。每個進度事件各佔一行 JSON。等待 `done`、`draft` 或 `failed` 和程序結束碼即可，無需循環呼叫模型。輸出會在以下位置保存。

| 專案內檔案 | 用途 |
| --- | --- |
| `auto/events.jsonl` | 階段、時間與精簡結果 |
| `auto/usage.json` | 逐次模型、原始計數、快取與費用，計入 tokens 指令 |
| `auto/plan.json`、`auto/memory.json` | 已通過檢查的分鏡資料與短摘要 |
| `auto/check.log`、`auto/render.log` | 完整檢查與匯出記錄，保留在本機 |
| `auto/quality.json`、`auto/preview.jpg` | 逐格解碼檢查與成片抽樣 |
| `auto/report.json` | 完成報告、影片路徑及校驗碼 |

費用欄為引擎回報或依標準 API 費率估算的美元金額，訂閱額度、實際帳單與本機耗電另計。推理 tokens 已含在輸出中。影像、文字位置和聲音的自動檢查無法判斷所有敘事問題，尤其要複查片頭、字幕與主體是否對應，以及畫面邊緣文字的警告。
