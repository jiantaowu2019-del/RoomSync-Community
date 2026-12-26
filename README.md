# RoomSync Community Platform · 本地 v1

本地候选入口为 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)。在两个不同的 Chrome 配置或普通窗口和无痕窗口中登录，分别体验发起者和参加者。

| 体验账号 | 密码 | 建议流程 |
| --- | --- | --- |
| Casey | `Casey-local-v1` | 在「我的活动 → 我发起的」打开「周日社区午餐」。查看报名名单，编辑时间和地点，核对新旧安排和通知人数，再保存。 |
| 小周 | `Zhou-local-v1` | 在「活动通知」打开更新，再打开活动确认报名仍有效。也可以取消报名，并在「我的活动」回看记录。 |

候选数据包含两名午餐活动报名成员。小周可以报名还剩一席的「周末羽毛球」，Casey 可以查看满员的「周六桌游夜」。活动日期随首次导入日期生成。重复导入保留已有活动和报名。活动时间按浏览器的本地时区填写和显示。

## 本地启动

从 Community 仓库根目录运行 PowerShell 命令。开发环境使用 Python 3.14、Node.js 26、PostgreSQL 18 和本机 Chrome。若 Python 或 PostgreSQL 安装路径不同，使用对应的可执行文件。已启动的实例可直接访问，无需重复初始化。

```powershell
$python = 'C:\Users\jiant\AppData\Local\Python\pythoncore-3.14-64\python.exe'
& $python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Push-Location web
npm.cmd ci --no-audit --no-fund
npm.cmd run build
Pop-Location
```

首次启动独立的数据库实例时执行以下命令。此实例只监听 127.0.0.1，且只用于本地合成数据。

```powershell
$pg = 'C:\Program Files\PostgreSQL\18\bin'
New-Item -ItemType Directory -Force work | Out-Null
& "$pg\initdb.exe" -D work/pgdata -U roomsync -A trust -E UTF8 --locale=C
& "$pg\pg_ctl.exe" start -D work/pgdata -l work/postgres.log -o '-h 127.0.0.1 -p 55436' -w
& "$pg\createdb.exe" -h 127.0.0.1 -p 55436 -U roomsync roomsync_community
$env:ROOMSYNC_DATABASE_URL = 'postgresql://roomsync@127.0.0.1:55436/roomsync_community'
.\.venv\Scripts\python.exe -m api.setup --fixtures
.\.venv\Scripts\python.exe -m uvicorn api.main:app --host 127.0.0.1 --port 8765
```

之后启动时可直接启动已有 PostgreSQL 数据目录，再运行 Uvicorn。若使用固定端口上已经运行的 Community 实例，直接进入页面。要准备一套干净的合成数据，创建一个新数据库，再用 `ROOMSYNC_DATABASE_URL` 指向该库并运行带 `--fixtures` 的初始化命令。

## 测试

在现有 Community PostgreSQL 实例上创建专用集成测试库。每项测试在该库的独立 schema 内运行。

```powershell
& "$pg\createdb.exe" -h 127.0.0.1 -p 55436 -U roomsync roomsync_community_test
$env:ROOMSYNC_TEST_DATABASE_URL = 'postgresql://roomsync@127.0.0.1:55436/roomsync_community_test'
.\.venv\Scripts\python.exe -m pytest -q
npm.cmd --prefix web run check
npm.cmd --prefix web run build
```

浏览器测试会修改测试数据。每次完整复跑用一个新建数据库，避免复用上次走查后已改期的午餐活动。在仓库根目录的一个终端启动浏览器专用 API。

```powershell
$pg = 'C:\Program Files\PostgreSQL\18\bin'
$browserDb = 'roomsync_browser_' + (Get-Date -Format yyyyMMddHHmmss)
& "$pg\createdb.exe" -h 127.0.0.1 -p 55436 -U roomsync $browserDb
$env:ROOMSYNC_DATABASE_URL = "postgresql://roomsync@127.0.0.1:55436/$browserDb"
.\.venv\Scripts\python.exe -m api.setup --fixtures
.\.venv\Scripts\python.exe -m uvicorn api.main:app --host 127.0.0.1 --port 8766
```

在另一个终端从仓库根目录运行。可用 `ROOMSYNC_EVIDENCE_DIR` 另指定截图目录。

```powershell
npm.cmd --prefix web run test:browser
```

## 实现说明

- React 和 TypeScript 实现获批原型的页面和操作顺序。会话由本地账号登录建立，浏览器以独立 Cookie 区分账号。通知在进入页面、窗口重新获得焦点和每 8 秒刷新时同步。
- FastAPI 提供会话、活动发现与个人列表、活动详情、发布、编辑与取消、个人报名和通知接口。PostgreSQL 持久化活动、报名历史、每次变更及其收件人的独立已读状态。说明为选填。
- 报名、取消和编辑在同一活动行上加锁。改期或改地点的审阅阶段只返回新旧安排与收件人数。确认时重新检查活动版本及状态，随后在同一事务中保存活动、更新和接收人。报名或其他变更使审阅过期时，界面提示重新载入。
- 演示身份切换改成实际的登录和退出，两套浏览器会话分别使用 Casey 和小周。参与人数、余位和报名状态来自本地 API。原型里从发起者页面跳转模拟接收人的入口由小周的独立会话承接。
