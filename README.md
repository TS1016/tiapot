# tiapot：英雄聯盟群組 Discord Bot

tiapot 是給英雄聯盟群組用的 Discord bot：開局自動分析 10 人戰績、預估勝率、教你怎麼針對對面的高勝率玩家；自訂時自動分隊；菜雞名單會在排到雷隊友時警告；另外還有播歌、整人、小遊戲、等級與商店。

> 這份說明是寫給第一次架 bot 的人看的。照著做大約 30 分鐘可以完成。

---

## 目錄

1. [你需要準備的東西](#1-你需要準備的東西)
2. [建立 Discord bot](#2-建立-discord-bot)
3. [申請 Riot API 金鑰](#3-申請-riot-api-金鑰)
4. [啟動 tiapot（推薦用 Docker）](#4-啟動-tiapot推薦用-docker)
5. [在 Discord 裡設定](#5-在-discord-裡設定)
6. [讓 bot 24 小時運作](#6-讓-bot-24-小時運作)
7. [功能與指令一覽](#7-功能與指令一覽)
8. [常見問題](#8-常見問題)
9. [規則與隱私](#9-規則與隱私)

---

## 1. 你需要準備的東西

| 東西 | 用途 | 去哪裡拿 |
| --- | --- | --- |
| Discord 帳號 + 一個你有管理權限的伺服器 | 放 bot | — |
| Discord bot 的 Token | 讓程式登入成 bot | [Discord 開發者後台](https://discord.com/developers/applications) |
| Riot API 金鑰 | 查戰績、對局 | [Riot 開發者入口](https://developer.riotgames.com) |
| 一台電腦或雲端主機 | 跑 bot 程式 | 你自己的電腦或 VPS |
| Docker Desktop（推薦） | 一鍵啟動 bot + 音樂伺服器 | [docker.com](https://www.docker.com/products/docker-desktop/) |

**重要觀念：** Discord 只負責顯示 bot 和轉送訊息，真正執行指令的是你電腦上跑的程式。程式關掉，bot 就會離線。

---

## 2. 建立 Discord bot

1. 打開 [Discord 開發者後台](https://discord.com/developers/applications)，按右上角 **New Application**，名字填 `tiapot`。
2. 在 **General Information** 頁複製 **Application ID**，等一下要填到 `DISCORD_CLIENT_ID`。
3. 左邊選 **Bot**：
   - 按 **Reset Token** → 複製 Token（只會顯示一次，**不要給任何人看**），等一下填到 `DISCORD_TOKEN`。
   - 往下找到 **Privileged Gateway Intents**，把這兩個打開：
     - ✅ **Server Members Intent**
     - ✅ **Message Content Intent**（鸚鵡模式、猜英雄、自動回應、等級需要）
   - 按 **Save Changes**。
4. 邀請 bot 進伺服器：把下面網址的 `你的APPLICATION_ID` 換掉，貼到瀏覽器打開，選你的伺服器：

```
https://discord.com/oauth2/authorize?client_id=你的APPLICATION_ID&permissions=1102081805328&scope=bot%20applications.commands
```

這組權限包含：讀寫訊息、嵌入連結、連語音、說話、移動成員（分隊用）、管理暱稱（暱稱輪盤）、管理身分組（名字顏色、菜雞頭銜、壽星）、管理頻道（揪團臨時語音）、禁言成員（決鬥）。

5. 開啟 Discord 的開發者模式（使用者設定 → 進階 → 開發者模式），然後右鍵你的伺服器 → **複製伺服器 ID**，等一下填到 `DISCORD_GUILD_ID`。

---

## 3. 申請 Riot API 金鑰

1. 用 Riot 帳號登入 [developer.riotgames.com](https://developer.riotgames.com)。
2. 首頁就有一把 **Development API Key**，複製它填到 `RIOT_API_KEY`。
3. ⚠️ **開發金鑰每 24 小時就會失效**。失效後所有戰績功能都會停擺（bot 會在戰報頻道提醒）。
   - 測試期間：每天回來按 **Regenerate**，把新金鑰換進 `.env`，重新啟動 bot。
   - 長期使用：在入口網站 **Register Product** → 選 **Personal API Key**，描述填「私人 Discord 群組用的戰績與對局分析 bot」。通過後金鑰不會每天過期。審核需要一些時間。

---

## 4. 啟動 tiapot（推薦用 Docker）

### 方法 A：Docker（推薦，最省事，也最容易 24 小時運作）

1. 安裝 [Docker Desktop](https://www.docker.com/products/docker-desktop/) 並打開它。
2. 把 tiapot 資料夾解壓縮到一個固定的位置，例如 `C:\tiapot` 或 `~/tiapot`。
3. 在資料夾裡把 `.env.example` 複製一份，改名為 `.env`，用記事本打開，填好：
   - `DISCORD_TOKEN`
   - `DISCORD_CLIENT_ID`
   - `RIOT_API_KEY`
   - `DISCORD_GUILD_ID`（建議填，指令會立即出現）
4. 在這個資料夾開終端機（Windows：資料夾空白處按住 Shift + 右鍵 →「在終端機中開啟」），輸入：

```bash
docker compose up -d --build
```

5. 看紀錄確認有沒有上線：

```bash
docker compose logs -f tiapot
```

看到 `✅ tiapot 已上線` 和 `[lavalink main] 已連線` 就成功了（Lavalink 第一次啟動要等 30 秒左右）。按 Ctrl + C 離開紀錄畫面，bot 會繼續跑。

常用指令：

| 想做的事 | 指令 |
| --- | --- |
| 停止 | `docker compose down` |
| 重新啟動（例如換了 Riot 金鑰） | `docker compose restart tiapot` |
| 更新程式後重建 | `docker compose up -d --build` |
| 看紀錄 | `docker compose logs -f tiapot` |

所有資料（綁定、菜雞名單、Elo、金幣…）存在 `data/tiapot.db`，備份這個檔案就好。

### 方法 B：不用 Docker（適合開發、測試）

需要 [Node.js 22](https://nodejs.org) 和 [Java 17 以上](https://adoptium.net)。

1. 下載 Lavalink v4 的 `Lavalink.jar`（[github.com/lavalink-devs/Lavalink/releases](https://github.com/lavalink-devs/Lavalink/releases)），放進 `lavalink` 資料夾，然後在那裡執行 `java -jar Lavalink.jar`。
2. 在 `.env` 把 `AIRHORN_FILE` 改成 airhorn.wav 的完整路徑，例如 `C:/tiapot/sounds/airhorn.wav`。
3. 在 tiapot 資料夾執行：

```bash
npm install
npm run deploy   # 註冊斜線指令（第一次、或指令有改時）
npm start
```

---

## 5. 在 Discord 裡設定

1. 管理員輸入 `/setup`，至少設定：
   - `report_channel`：戰報頻道（開局分析、賽後戰報、週報、版本更新都發在這）
   - `voice_blue`、`voice_red`、`voice_lobby`：自訂分隊用的語音頻道（按「開打」會自動把人移過去）
   - `dj_role`：DJ 身分組（可以直接跳歌、停歌）
2. **身分組順序很重要**：伺服器設定 → 身分組，把 tiapot 的身分組拖到一般成員的身分組**上面**，不然改不了大家的暱稱和身分組。
3. 每位成員：
   - `/link riot_id:名字#TW2` → 照指示換頭像 → 按「我換好了」
   - `/autolive state:開啟` → 之後每次開局自動推送分析
4. 想被整的人自己輸入 `/prank optin`（沒加入的人不會被整）。
5. 不知道怎麼用就打 `/help`。

---

## 6. 讓 bot 24 小時運作

要 24 小時都能用，需要三件事同時成立：

1. **一台一直開著、一直連網的機器在跑程式**
2. **程式當掉或機器重開時會自動重啟**：`docker-compose.yml` 已經設定 `restart: unless-stopped`，只要 Docker 有跑，bot 就會自己起來
3. **長期有效的 Riot API 金鑰**：申請 Personal API Key（見第 3 節）

### 選項一：用家裡的電腦（免費）

- Docker Desktop → Settings → General → 勾選 **Start Docker Desktop when you sign in**（開機自動啟動）。
- Windows：設定 → 系統 → 電源 → 螢幕與睡眠，把「睡眠」設成**永不**（螢幕可以關，電腦不能睡）。
- macOS：系統設定 → 能源 → 勾選「顯示器關閉時防止自動進入睡眠」。
- 缺點：電腦關機、斷網、停電時 bot 就離線。

### 選項二：雲端主機 VPS（最穩定，每月約幾美元起）

選一家雲端主機商開一台 **Ubuntu、2 GB 記憶體以上** 的主機（Lavalink 需要約 0.5～1 GB）。用 SSH 連進去後：

```bash
# 安裝 Docker（官方一鍵腳本）
curl -fsSL https://get.docker.com | sh

# 把 tiapot 資料夾傳上去（在你自己電腦執行；或用 WinSCP、FileZilla 拖上去）
scp -r ./tiapot 使用者@主機IP:~/

# 回到主機上
cd ~/tiapot
cp .env.example .env
nano .env            # 填金鑰，Ctrl+O 存檔、Ctrl+X 離開
docker compose up -d --build
```

之後主機重開機，Docker 會自動把 tiapot 拉起來。關掉 SSH 視窗也不影響。

### 選項三：免費雲端方案

有些雲端商提供永久免費的小主機，但常有記憶體小、閒置休眠、流量等限制，播歌容易卡。可以試，但不保證穩定。

### 自動健康檢查

tiapot 每 5 分鐘會自我檢查一次。**Riot 金鑰失效**或**音樂伺服器斷線**時，會在戰報頻道通知（每 6 小時最多一次）。

---

## 7. 功能與指令一覽

輸入 `/` 就會跳出所有指令和參數說明，`/help` 有分類說明。

### 英雄聯盟

| 指令 | 功能 |
| --- | --- |
| `/link` `/unlink` `/me` | 綁定帳號、查看自己的資料 |
| `/autolive` | 開局自動在戰報頻道推送分析（可加語音播報） |
| `/live` | 手動查詢正在進行的對局：10 人戰績、勝率預估、威脅玩家、時間軸提醒、菜雞警告 |
| `/player` `/history` `/compare` | 玩家檔案、近期對局、兩人比較 |
| 右鍵成員 →「查看 LoL 戰績」 | 不用打字查戰績 |
| `/leaderboard` | 群內排行（段位、本週勝率、場數、陣亡） |
| `/duo` | 雙排速配度、最佳拍檔 |
| `/build` `/counter` | 出裝、克制速查（統計自 bot 累積的對局，越用越準） |
| `/pool` `/nemesis` | 英雄池建議、剋星與苦主 |
| `/lpgraph` `/goal` `/achievements` | 段位走勢、段位目標、群內成就 |
| `/rotation` `/status` | 免費英雄、伺服器狀態 |
| `/predict` | 賽前預測神算排行（開局推播下面有預測按鈕） |
| `/chicken add/list/info/vote/remove` | 菜雞名單 |
| `/team start/add/remove/split/result/setscore/elo` | 自訂分隊（平衡、位置、隊長選人、隨機）與群內 Elo |
| `/customrule` `/lfg` | 自訂局特殊規則、揪團 |

**自動功能**（需設定戰報頻道）：賽後戰報（MVP、最需要加油、毒舌評語）、五殺公告、升降段公告、成就解鎖、每週報告（週一 10:00）、本週菜雞頭銜、每月頒獎（每月 1 日）、新版本提醒、每日一圖（12:00）。

### 播歌

`/play` `/skip` `/voteskip` `/queue` `/nowplaying` `/pause` `/resume` `/loop` `/shuffle` `/volume` `/lyrics` `/playlist`

預設從 SoundCloud 搜尋，也可以貼 SoundCloud、Bandcamp 連結或音檔網址。歌單存成「開打」的話，自訂按開打時會自動播放。

### 趣味與整人

| 指令 | 功能 |
| --- | --- |
| `/prank optin/optout/list` | 整人名單（只有加入的人會被整） |
| `/nickroulette` | 暱稱輪盤：大家提名、投票，改 24 小時暱稱 |
| `/parrot` | 鸚鵡模式 10 分鐘 |
| `/airhorn` | 語音頻道喇叭突襲（冷卻 5 分鐘） |
| `/roast` `/mindread` | 戰績吐槽、讀心術 |
| `/giveaway` | 抽獎（中獎的人要請大家吃雞排） |
| `/fortune` `/duel` `/guess` `/trivia` `/random` `/undercover` | 運勢、決鬥、猜英雄、問答、隨機英雄挑戰、誰是臥底 |

### 社群

`/daily` `/shop` `/rank` `/quote`（右鍵訊息 →「加入名言」）`/birthday` `/schedule` `/remind` `/poll` `/ask` `/autoreply` `/pet`

### 停止指令

| 指令 | 作用 |
| --- | --- |
| `/stop` | 列出所有進行中的活動，按鈕逐項停止 |
| `/stop target:播歌` | 停止播歌（沒權限的人會變成投票，過半數通過） |
| `/stop target:我身上的整人效果` | 被整的人隨時可以自己解除，不用投票 |
| `/stop target:遊戲` / `自訂分隊` / `投票、預測、揪團` / `對局時間軸提醒` | 停止該類活動 |
| `/stop target:我的開局推播` | 關掉自己的自動推播 |
| `/stop target:全部` | 管理員緊急停止所有活動 |

---

## 8. 常見問題

**打 `/` 看不到 tiapot 的指令**
- `.env` 有填 `DISCORD_GUILD_ID` 的話會立即出現；沒填的話要等最多 1 小時。
- 確認邀請網址有包含 `applications.commands`。
- 重新跑一次：`docker compose restart tiapot`（啟動時會自動註冊指令）。

**指令回覆「Riot API 金鑰失效了」**
- 開發金鑰每 24 小時過期。到 Riot 開發者入口重新產生，貼進 `.env`，然後 `docker compose restart tiapot`。長期解法是申請 Personal API Key。

**選角時沒有出現菜雞警告**
- 這是故意的。Riot 規定第三方工具不能在選角階段顯示隊友名字或戰績，所以要等進入讀取畫面後才會警告。

**`/live` 說不在遊戲中**
- 要進入讀取畫面後才查得到；選角階段查不到。

**播歌沒反應 / 說音樂伺服器未連線**
- `docker compose logs lavalink` 看 Lavalink 有沒有錯誤。第一次啟動要等 30 秒左右。
- 找不到歌：預設只搜尋 SoundCloud，換個關鍵字或直接貼連結試試。

**暱稱輪盤、名字顏色、菜雞頭銜失敗**
- 把 tiapot 的身分組拖到成員身分組上面。伺服器擁有者的暱稱任何 bot 都改不了。

**某些玩家顯示「隱藏玩家」**
- 對方開了 Riot 的隱藏名稱功能，tiapot 不會查他的資料（Riot 政策）。

**查詢很慢**
- Riot API 有流量上限（每 2 分鐘 100 次），一次完整的 10 人分析要抓很多資料。tiapot 會先顯示段位，再補上近期戰績。比賽資料會存起來，越用越快。

---

## 9. 規則與隱私

- 只用 Riot 官方公開 API。不讀遊戲記憶體或畫面，選角階段不查任何人，不還原開了隱藏名稱的玩家，不顯示改名紀錄。
- 對局建議只提供選項，不替玩家做決定；對局中不推送大招、等級等即時情報。
- 賽前預測不設任何押注。
- 菜雞名單只在本群可見，原因限遊戲內行為（會擋電話、網址），90 天沒有新回報會降為「觀察中」。
- 整人功能只對自己加入整人名單的人有效，隨時可退出、隨時可用 `/stop prank` 解除。
- 自訂分隊戰績只記錄在 bot 自己的資料庫，不從 Riot 抓自訂局資料。
- 歌詞有版權，`/lyrics` 只提供搜尋連結。

tiapot isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.

---

## 檔案結構（給想改程式的人）

```
tiapot/
├─ src/
│  ├─ index.js            主程式（事件分派）
│  ├─ deploy-commands.js  註冊斜線指令
│  ├─ config.js           讀取 .env
│  ├─ db.js               SQLite 資料庫
│  ├─ riot.js             Riot API（自動排隊、429 重試、快取）
│  ├─ ddragon.js          英雄、物品資料
│  ├─ music.js            播歌（Lavalink）
│  ├─ activities.js       進行中活動清單（/stop 用）
│  ├─ jobs.js             背景排程（開局偵測、賽後、週報、生日、提醒…）
│  ├─ lol/                對局分析、統計、分隊演算法、賽後處理
│  └─ commands/           各類指令
├─ test/                  自動測試（npm test）
├─ lavalink/application.yml  音樂伺服器設定
├─ sounds/airhorn.wav     喇叭突襲音效
├─ docker-compose.yml     一鍵啟動
└─ .env.example           設定範本
```

想新增會持續一段時間的功能時，啟動時呼叫 `activities.register(...)` 登記並提供 `stop()`，它就會自動出現在 `/stop` 清單裡。
