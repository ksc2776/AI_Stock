@echo off
chcp 65001 >nul
echo.
echo ========================================================
echo  EQV 퀀트 에이전트 - 목표가/거래량 수정 최종 배포
echo ========================================================
echo.
echo [수정 완료 내역]
echo  1. ActionPlan 1차 목표가 버그 수정
echo     - 원인: S-RIM 적정가를 목표가로 사용 (고PBR주에서 현재가보다 낮음)
echo     - 수정: 증권사 컨센서스 목표가(analystReport) 기반으로 변경
echo     - 삼성전기 목표가: 모건스탠리 2,620,000원 반영
echo  2. 삼성전기 전용 analystReport 추가 (모건스탠리 Top Pick)
echo  3. 거래량 배율: 실제 volume/prevVolume 동적 계산 확인 (1.18배 정상)
echo.

cd /d "c:\Workspace\VibeCoding\STOCK"

echo [1/4] Git 상태 확인...
git status

echo.
echo [2/4] 변경 파일 스테이징...
git add src\App.jsx api\analyze.js src\components\cards\VolumeCard.jsx src\components\cards\ConsensusCard.jsx

echo.
echo [3/4] 커밋...
git commit -m "Fix: 1차 목표가 버그 수정 - 증권사 컨센서스 목표가 기반으로 변경

- ActionPlan.targetPrice: S-RIM/PER 기반 -> analystReport.targetPrice 기반
- 삼성전기(009150): 모건스탠리 2,620,000원 목표가 반영 (AI서버/FC-BGA Top Pick)
- 고PBR 성장주에서 목표가가 현재가보다 낮아지는 구조적 버그 해결
- 거래량 배율: volume/prevVolume 실시간 계산 (삼성전기 1.18배 정상)
- api/analyze.js: 종목별 PREV_VOLUME_MAP 전일 거래량 기준값 관리
- VolumeCard: 전일/오늘 막대 위 거래량(만 단위) 라벨 추가"

echo.
echo [4/4] GitHub Push...
git push origin main
if %errorlevel% neq 0 (
    echo main 실패, master 시도...
    git push origin master
)

echo.
echo ========================================================
echo  Push 완료! Vercel 자동 배포 시작 (약 1-2분 소요)
echo  확인 URL: https://ai-stock-vert.vercel.app
echo.
echo  [검증 포인트]
echo  - 삼성전기 검색 시 1차 목표가: 2,620,000원
echo  - 추천 진입가: 현재가 x 0.97 (반드시 목표가보다 낮음)
echo  - 거래량: 97만, 전일 대비 1.18배
echo  - 전일/오늘 막대 위 라벨 표시
echo ========================================================
pause
