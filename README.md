# 资产盘点管理系统

轻量级局域网资产管理工具，支持手机扫码录入、分配追踪、盘点核查、报废记录。基于 Node.js + SQLite，无需数据库服务器，双击启动。

## 快速启动

1. 安装 [Node.js](https://nodejs.org)（LTS 版本）
2. Windows：双击 `start.bat`
3. Mac/Linux：`./start.sh`
4. 浏览器打开 http://localhost:2999

## 默认账户

| 用户名 | 密码 | 备注 |
|--------|------|------|
| admin | admin123 | 首次登录后请修改密码 |

## 核心功能

- **资产台账**：增删改查，按分类 / 状态筛选，导出 CSV / Excel
- **手机扫码**：资产详情页生成二维码标签，手机扫码直达详情（需同一局域网）
- **分配管理**：每条资产可分配给具体成员
- **盘点流程**：发起盘点任务，逐一扫码核查
- **报废记录**：记录报废原因、处理人、日期
- **成员管理**：管理员可增删成员、重置密码

## 资产分类

| 分类 | 编号格式 |
|------|----------|
| 电脑 / 笔记本 | PC-xxx |
| 显示器 / 外设 | MN-xxx |
| 硬盘 / 存储 | ST-xxx |
| 工具设备 | TL-xxx |
| 专业设备 | EQ-xxx |

## 局域网访问

启动后终端显示局域网 IP，同一 WiFi 内的同事用该地址访问即可。

## 数据备份

所有数据存储在 `data.db`（SQLite），备份时复制该文件即可。管理员也可通过 `/api/backup` 接口下载。

## 修改端口

```bash
# Mac/Linux
PORT=8080 node server.js

# Windows
set PORT=8080 && node server.js
```

## Tech Stack

Node.js · Express · SQLite (better-sqlite3) · Vanilla JS
