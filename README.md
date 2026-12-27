# Core 3000+ 영단어 스튜디오 (CEFR A1~C1)

MIT 라이선스 오픈소스 어휘 데이터와 기기 내장 음성 합성(Web Speech API)을 활용해 영어 단어와 한글 뜻을 암기·자동듣기·게임으로 연습할 수 있는 PWA 웹앱입니다.

> **비제휴 고지:** 본 프로젝트는 독립적인 영어 학습 프로젝트이며 Oxford University Press와 제휴·승인 관계가 없습니다.

## 주요 기능

- **CEFR A1~C1 핵심 영단어 3,349단어**
  - 레벨 필터: A1 입문(489), A2 초급(521), B1 중급(465), B2 중상급(882), C1 고급(992)
  - 30단어 묶음(Day) 학습, 난이도순·알파벳순·안맞춤 우선·랜덤 셔플
- **소리 & 자동 듣기 (iPhone Safari 최적화)**
  - 기기 내장 **Web Speech API**로 미국식(`en-US`)·영국식(`en-GB`) 영어 발음과 한국어(`ko-KR`) 뜻을 동일한 음량 엔진으로 또렷하게 재생
  - **4가지 자동 듣기 모드**: 영→한 / 한→영 / **영어만 듣기** / **한글만 듣기**
  - 영어/한글 독립 음량 밸런스 조절
- **가리기 기능**
  - 모두 보기 / **한글 가리기 (영→한)** / **영어 가리기 (한→영)**
- **수동 속도 + 자동 속도 조절**
  - 수동 배속 (`0.5x ~ 2.0x`) 및 단어 간 멈춤 간격 (`0.3초 ~ 4.0초`)
  - **자동 속도 조절**: 적응형 스마트 속도(안맞춤 천천히 / 맞춤 빠르게) & 점진적 가속 트레이닝
- **단어 게임 3종**
  - 4지선다 퀴즈 (영→한, 한→영, 듣고 맞추기), 카드 짝맞추기, 받아쓰기 챌린지
- **맞춤 / 안맞춤 체크, 다크모드, iOS PWA 오프라인 캐시**

## 오픈소스 라이선스 및 저작권 표시

이 저장소의 코드 자체는 [MIT License](LICENSE)로 배포됩니다.  
포함된 어휘 및 발음기호 데이터는 모두 MIT 라이선스 오픈소스만 사용하며, 별도의 제3자 저작권 음원 파일은 포함하지 않습니다. 상세 라이선스 전문은 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)를 참고하세요.

| 구성 요소 | 출처 저장소 | 저작권 / 라이선스 |
| --- | --- | --- |
| 어휘(A1~C1), 품사, 영영 뜻, 한글 번역 | [dnizfor/vocabulary-flashcard-dataset](https://github.com/dnizfor/vocabulary-flashcard-dataset) | Copyright © 2026 Dnizfor · **MIT License** |
| 미국식/영국식 IPA 발음기호 | [open-dict-data/ipa-dict](https://github.com/open-dict-data/ipa-dict) | Copyright © 2016 dohliam · **MIT License** |
| 영어/한국어 음성 출력 | 브라우저 내장 Web Speech API | 기기 내장 TTS 사용 (음원 재배포 없음) |

## 로컬 실행 방법

```bash
python3 server.py
```

실행 후 `http://127.0.0.1:8787` 접속 (배포 주소: https://xjustice.github.io/oxford3000-vocab-app/).
