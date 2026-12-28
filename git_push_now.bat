@echo off
chcp 65001 >nul
cd /d "c:\Workspace\VibeCoding\STOCK"
git add -A
git commit -m "Fix: 1차 목표가 analystReport 기반 수정, 거래량 배율 실시간 계산

- actionPlan.targetPrice: S-RIM/fairValue -> analystReport.targetPrice 기반
- 삼성전기: 모건스탠리 목표가 2,620,000원 반영 (진입가 항상 < 목표가 보장)
- api/analyze.js: 종목별 PREV_VOLUME_MAP, KST analysisTimeISO 반환
- VolumeCard: 전일/오늘 막대 위 거래량 라벨 추가"
git push origin main
if %errorlevel% neq 0 git push origin master
echo.
echo 완료! https://ai-stock-vert.vercel.app 에서 1-2분 후 확인하세요.
pause
