/**
 * 레시피 프리셋 데이터
 * - Rubber Socket, Dial Offset, MPGA Socket 레시피 정의
 */

// Rubber Socket 레시피 (s_max, s_hard)
export const RUBBER_RECIPES = {
    "HBM3E": { s_max: 0.55, s_hard: 0.40 },
    "HBM4":  { s_max: 0.75, s_hard: 0.50 },
    "HBM4E": { s_max: 0.55, s_hard: 0.38 }
};

// Dial Offset 레시피 (Latch 모드 전용)
export const OFFSET_RECIPES = {
    "HBM3E Latch": { dial_offset: 0.40 },
    "HBM4 Latch":  { dial_offset: 0.50 }
};

// MPGA Socket 레시피 (d_h)
export const MPGA_RECIPES = {
    "HBM3E": { d_h: 9.95 },
    "HBM4":  { d_h: 9.75 },
    "HBM4E": { d_h: 9.95 }
};
