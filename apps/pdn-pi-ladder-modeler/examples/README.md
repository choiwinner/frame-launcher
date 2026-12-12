# PDN RLC 등가 모델러 — 검증용 예제 파일 안내

이 폴더에는 `pdn-pi-ladder-modeler`(모델 B · 모델 A)의 단일 2포트 및 **다포트(멀티-파워) Touchstone 자동 인식·탭별 모델링**을 검증할 수 있는 예제 파일들이 들어 있습니다.

---

## 1. 다포트(멀티-파워) Touchstone 예제 (신규)

### ① 합성 PDN 보드 멀티-파워 검증 샘플 (정답 RLC 기지)

| 파일명 | 포트 / 형식 | 포함 파워 레일 구성 | 권장 입력(IR Drop) 및 검증 포인트 |
| :--- | :--- | :--- | :--- |
| `sample_dual_power_vdd_vddq.s4p` | 4-Port v1 (RI, 50 Ω, 161점, 10 Hz~1 GHz) | • `VDD`: P1(`VRM_VDD`) → P2(`DUT_VDD`)<br>• `VDDQ`: P3(`VRM_VDDQ`) → P4(`DUT_VDDQ`) | • `VDD`: `10A / 35.0mV` ($R_{\text{total}}=3.50\text{ m}\Omega$, $L_{\text{dut}}=35\text{ pH}$, 디캡 1/2 SRF ≈ 547 kHz / 4.2 MHz)<br>• `VDDQ`: `10A / 62.0mV` ($R_{\text{total}}=6.20\text{ m}\Omega$, $L_{\text{dut}}=55\text{ pH}$, 디캡 1/2 SRF ≈ 693 kHz / 5.3 MHz)<br>• 미세 공통 GND 결합(2 pH) 포함. 2-Port 전체 LM 피팅 시 두 파워 모두 RMS 0.05 dB 이내 수렴 확인 |
| `sample_triple_power_interleaved.s6p` | 6-Port v1 (RI, 50 Ω, 161점, 10 Hz~1 GHz) | • `VDD_CORE`: P1(`BGA`) → P4(`DIE1`) + 여분 P6(`DIE2`) [3포트 레일]<br>• `VDDQ_MEM`: P2(`BGA`) → P5(`DIE`) [인터리브 2포트]<br>• `VPP_AUX`: P3(`DUT`) [단독 1포트] | • `VDD_CORE`: `10A / 25.0mV` ($R_{\text{total}}=2.50\text{ m}\Omega$)<br>• `VDDQ_MEM`: `10A / 45.0mV` ($R_{\text{total}}=4.50\text{ m}\Omega$)<br>• 포트 매핑 편집기에서 `VDD_CORE`의 `+ P6 분기` 버튼으로 두 번째 다이(`L_dut=60pH`)를 별도 탭으로 추가해 검증 가능 |

### ② 인터넷 공개 실제 EDA / VNA 다포트 Touchstone 파일 (scikit-rf 공식 테스트 데이터셋 출처)

| 파일명 | 포트 / 형식 | 출처 및 데이터 특징 | 검증 포인트 |
| :--- | :--- | :--- | :--- |
| `real_powersi_8port.s8p` | 8-Port v1 (RI, 50 Ω, 300점, 10 MHz~3 GHz) | Cadence Sigrity PowerSI 실제 패키지 추출 (`psi_pkg_wb_pre-layout.spd`)<br>• `VDD25`: P5(BGA)→P1(DIE)<br>• `VDD125`: P6(BGA)→P2(DIE)<br>• `DATA1`: P7→P3, `DATA2`: P8→P4 | • 인터리브 8포트 자동 분류 및 BGA→DIE 역할 자동 배정 검증<br>• `DATA1`/`DATA2` 신호선 힌트(`신호?`) 표시 및 매핑 편집기에서 체크 해제(제외) 테스트<br>• 1 GHz 초과(3 GHz) 동적 로그 축 및 타 포트 상호 결합 경고 배지 확인 |
| `real_agilent_4port.s4p` | 4-Port v1 (dB, 75 Ω, 205점, 500 MHz~3.56 GHz) | Agilent E5071B VNA 4포트 실측 | • 비표준 기준 임피던스(`R 75`) 및 `dB` 포맷 파싱<br>• 500 MHz~3.56 GHz 고주파 대역 동적 플롯 검증 |
| `real_cst_6port_v2.s6p` | 6-Port **v2.0** (MA, 15.063 Ω, 1000점 + DC 0 Hz) | CST Microwave Studio Touchstone 2.0 | • `[Version] 2.0`, `[Number of Ports]`, 멀티라인 `[Reference]`, `[Network Data]`, `0 Hz` DC 점 파싱 검증 |
| `real_ansys_4port.s4p` | 4-Port v1 (MA, 50 Ω, DC + 1 GHz) | Ansys HFSS 2018.2 터미널 데이터 (`1_T1`, `1_T2`, `2_T1`, `2_T2`) | • `! Port[i] = ...` 주석 및 데이터 중간 `! Port Impedance` 주석 무시, 인터리브 쌍 `T1`(P1↔P3) / `T2`(P2↔P4) 자동 분리 검증 (유효 주파수 점 1개이므로 피팅 최소 점 수 안내 확인용) |

---

## 2. 기존 단일 2포트 / CSV 예제

| 파일명 | 형식 | 용도 |
| :--- | :--- | :--- |
| `sample_pdn_board.s2p` | 2-Port v1 (RI, 50 Ω, 201점) | 표준 보드 PDN 2포트 기준 파일 (모델 B 2-Port 전체 피팅 및 ADS `Z(2,2)` 데모 기준) |
| `sample_vna_shunt_thru_vrm_pdn.s2p` | 2-Port v1 (MA, 50 Ω, 201점) | VNA 2-Port Shunt-Thru(`S21`) 실측 추출 모드 및 `L_vrm` 자동 피팅 검증 |
| `sample_series_thru_mlcc_bank.s2p` | 2-Port v1 (DB, 50 Ω, 201점) | 2-Port Series-Thru(`-1/Y21`) 직렬 부품 추출 모드 검증 |
| `real_ansys_capacitor_30_80MHz.s2p` | 2-Port v1 (MA, 50 Ω, 30~80 MHz) | Ansys Circuit Design 실제 커패시터 모델 파일 |
| `sample_pdn_complex.csv` / `sample_pdn_mag_only.csv` | CSV (복소 / 크기 단독) | CSV 임피던스 곡선 불러오기 검증 |

---

## 3. 빠른 검증 순서 및 결과 확인 포인트

1. 모델 B([pdn_pi_ladder_modeler_b.html](../pdn_pi_ladder_modeler_b.html)) 또는 모델 A([pdn_pi_ladder_modeler_a.html](../pdn_pi_ladder_modeler_a.html))를 엽니다. (전체 기능 설명은 [앱 사용 가이드](../README.md) 참고)
2. `2. S-parameter 임피던스 입력`에서 `sample_dual_power_vdd_vddq.s4p`를 선택합니다.
3. 상단에 **멀티-파워 바**와 **파워별 IR Drop 일괄 입력표**가 자동 표시되면 `VDD`(35.0 mV), `VDDQ`(62.0 mV)를 입력(또는 `참고값 적용` 클릭)하고 **`🚀 전체 파워 일괄 피팅`**을 누릅니다.
4. `VDD` / `VDDQ` 개별 탭에서 아래 항목을 확인합니다.
   * **그래프 가시성**: 곡선 파일 모드에서는 옛날 수동 빨간 점 7개가 자동 숨김되며, **하늘색 모델 실선** 위에 **주황색 측정 점선**이 정확히 포개져 보입니다. 마우스 호버 시 실시간 `측정 |Z| vs 모델 |Z| · 오차(dB / %)`가 표시됩니다.
   * **하단 오차 비교표**: 불러온 측정 곡선에서 자동 추출한 **대표 7지점**의 정합 오차(dB / %)가 표시됩니다.
   * **범용 디캡 뱅크 & `SRF` 정렬**: `저주파 벌크`, `중주파 디캡 1`, `고주파 디캡 2`는 특정 용량 제약이 없는 범용 RLC 뱅크이며, `디캡 1 SRF ≤ 디캡 2 SRF` 순으로 자동 정렬되어 각 카드 하단에 `SRF`가 표시됩니다.
5. **`📊 전체 요약 & 겹쳐보기`** 탭에서 전체 파워 비교표(TSV 복사)·다중 곡선 오버레이·통합 `.lib` Netlist를 확인하고, 허브([index.html](../index.html)) 상단 **`↔ 모델 A로 전달`** 버튼으로 모델 A에서도 즉시 비교할 수 있습니다.
