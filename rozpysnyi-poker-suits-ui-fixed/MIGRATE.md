# Міграція рейтингу та акаунтів з Render PostgreSQL

## 1. Візьміть URL бази
Render → ваш **Postgres** → **Connections** → **Internal Database URL**  
(або External, якщо запускаєте міграцію з свого ПК)

## 2. На сервері гри (Render Shell)
У сервісі **Web Service** гри:

```bash
# якщо DATABASE_URL уже доданий у Environment — просто:
node migrate-from-pg.js
```

Або один раз:

```bash
export DATABASE_URL="postgresql://USER:PASSWORD@HOST/DB"
node migrate-from-pg.js
```

У логах має з’явитись:
- `users.json: N акаунтів`
- `ratings.json: all=… months=…`
- `Готово`

## 3. Перезапуск
Restart Web Service. Увійдіть старим логіном і паролем — мають працювати.

## 4. Авто-міграція при старті (опційно)
У Environment додайте:
- `DATABASE_URL` = Internal Database URL
- `MIGRATE_FROM_PG` = `1`

Після успішного переносу **приберіть** `MIGRATE_FROM_PG` (і за бажанням Postgres), щоб не перезаписувати JSON.

## Файли після міграції
- `data/users.json` — акаунти (паролі як у SQL, scrypt)
- `data/ratings.json` — загальний і місячний рейтинг
