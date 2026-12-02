# CRM для работы с блогерами

Локальное демо с пачками из Excel, чатами и аналитикой.

## Запуск в VS Code

Откройте папку проекта в VS Code. В терминале PowerShell выполните команды с Node.js 24.

```powershell
npm.cmd ci
npm.cmd run dev
```

Откройте [демо CRM](http://127.0.0.1:5186/).

## Общая таблица

Для импорта укажите путь к существующему Excel в файле `.env.local` в корне проекта.

```dotenv
CRM_WORKBOOK_PATH=C:/Documents/instagram-telegram.xlsx
```

Без этого параметра демо открывается с пустым списком пачек.

## Проверка

```powershell
node --test tests/batches.test.mjs
npm.cmd run build
```


## Тест Telegram

В локальном `.env.local` укажите аккаунт и данные приложения из [API development tools](https://my.telegram.org/apps).

```dotenv
CRM_TELEGRAM_ACCOUNT=@your_username
CRM_TELEGRAM_API_ID=123456
CRM_TELEGRAM_API_HASH=your_api_hash
```

В CRM откройте «Тест Telegram» и нажмите «Войти через QR». Отсканируйте QR в Telegram на подключаемом аккаунте. Если включена двухэтапная проверка, введите пароль в локальном окне.

По умолчанию диалог открыт в «Избранном». Для проверки входящих от другого тестового аккаунта укажите `CRM_TELEGRAM_TEST_PEER=@test_username` в `.env.local`. Окно показывает новые сообщения после подключения. Каждое тестовое сообщение требует отдельного подтверждения в форме.

Настройку TDLib и состояние сеанса можно менять в `server/telegram/`. Интерфейс и клиент локального API лежат в `src/telegram/`.

## Статическое демо

`npm.cmd run build:demo` собирает интерфейс в `dist` для публикации в корне сайта или в подпапке. Демо использует вымышленные пачки, хранит изменения в браузере и работает автономно. Для обновления GitHub Pages опубликуйте содержимое `dist` в корне ветки `gh-pages`.
