#!/usr/bin/env python3
"""Procedural glTF 2.0 (.glb) & SVG thumbnail generator for 3D Total Coordination MVP.

Uses ONLY Python 3 standard library + NumPy so it runs cleanly on Python 3.12 and 3.14
without external geometry dependencies (no trimesh / pygltflib required).

Outputs:
  - frontend/public/assets/avatar_base.glb   (body_mesh with 5 MorphTargets, face_mesh with front [0,1] UV, eyes_mesh)
  - frontend/public/assets/<item_id>.glb     (11 standard catalog items; tops & bottoms include 5 MorphTargets)
  - frontend/public/assets/thumbnails/<item_id>.svg (11 vector silhouettes)

Usage:
  python scripts/generate_dummy_assets.py
  python scripts/generate_dummy_assets.py --verify
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
import zlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

# ---------------------------------------------------------------------------
# Constants matching shared/contracts/catalog_types.ts & avatar_schema.json
# ---------------------------------------------------------------------------

MORPH_TARGET_KEYS: tuple[str, ...] = (
    "morph_chest_scale",
    "morph_waist_scale",
    "morph_hip_scale",
    "morph_shoulder_width",
    "morph_height_scale",
)

CLOTHING_MORPH_ITEMS: frozenset[str] = frozenset(
    {
        "top_blazer_01",
        "top_knit_01",
        "bottom_slacks_01",
        "bottom_skirt_01",
    }
)

CATALOG_ITEMS: tuple[dict[str, Any], ...] = (
    {
        "id": "hair_bob_01",
        "category": "hair",
        "slot": None,
        "name": "클래식 보브컷",
        "color": "#2C1E1A",
        "roughness": 0.45,
        "metalness": 0.05,
        "supports_morphs": False,
    },
    {
        "id": "hair_long_01",
        "category": "hair",
        "slot": None,
        "name": "롱 웨이브 헤어",
        "color": "#3B2820",
        "roughness": 0.42,
        "metalness": 0.05,
        "supports_morphs": False,
    },
    {
        "id": "top_blazer_01",
        "category": "top",
        "slot": None,
        "name": "테일러드 블레이저",
        "color": "#1F2937",
        "roughness": 0.75,
        "metalness": 0.04,
        "supports_morphs": True,
    },
    {
        "id": "top_knit_01",
        "category": "top",
        "slot": None,
        "name": "크루넥 니트 탑",
        "color": "#D6C7B2",
        "roughness": 0.88,
        "metalness": 0.0,
        "supports_morphs": True,
    },
    {
        "id": "bottom_slacks_01",
        "category": "bottom",
        "slot": None,
        "name": "와이드 슬랙스",
        "color": "#374151",
        "roughness": 0.80,
        "metalness": 0.02,
        "supports_morphs": True,
    },
    {
        "id": "bottom_skirt_01",
        "category": "bottom",
        "slot": None,
        "name": "미디 플리츠 스커트",
        "color": "#5B4E47",
        "roughness": 0.78,
        "metalness": 0.02,
        "supports_morphs": True,
    },
    {
        "id": "shoes_loafer_01",
        "category": "shoes",
        "slot": None,
        "name": "클래식 페니 로퍼",
        "color": "#111827",
        "roughness": 0.35,
        "metalness": 0.08,
        "supports_morphs": False,
    },
    {
        "id": "shoes_sneaker_01",
        "category": "shoes",
        "slot": None,
        "name": "미니멀 코트 스니커즈",
        "color": "#E5E7EB",
        "roughness": 0.58,
        "metalness": 0.02,
        "supports_morphs": False,
    },
    {
        "id": "acc_stud_01",
        "category": "accessory",
        "slot": "earring",
        "name": "골드 스터드 이어링",
        "color": "#D4AF37",
        "roughness": 0.22,
        "metalness": 0.90,
        "supports_morphs": False,
    },
    {
        "id": "acc_necklace_01",
        "category": "accessory",
        "slot": "necklace",
        "name": "슬림 펜던트 네크리스",
        "color": "#D4AF37",
        "roughness": 0.20,
        "metalness": 0.92,
        "supports_morphs": False,
    },
    {
        "id": "acc_glasses_01",
        "category": "accessory",
        "slot": "glasses",
        "name": "라운드 메탈 아이웨어",
        "color": "#333333",
        "roughness": 0.25,
        "metalness": 0.85,
        "supports_morphs": False,
    },
)

SKIN_COLOR_HEX = "#E8C3A9"
EYE_COLOR_HEX = "#231F20"
SCLERA_COLOR_HEX = "#F6F2ED"
IRIS_COLOR_HEX = "#3E2618"
CORNEA_COLOR_HEX = "#FFFFFF"
EYELID_COLOR_HEX = "#DCAD94"
EYEBROW_COLOR_HEX = "#2B201B"
EYELASH_COLOR_HEX = "#16110F"

MAX_AVATAR_BASE_BYTES = 3 * 1024 * 1024  # 3 MB hard ceiling

# Reference mannequin dimensions (meters, Y-up, +Z front, floor at y=0.0, height=1.68m)
REF_HEIGHT = 1.68
HEAD_CENTER_Y = 1.568
HEAD_RX = 0.079
HEAD_RY = 0.104
HEAD_RZ = 0.095
EAR_X = 0.081
EAR_Y = 1.552
EAR_Z = -0.004
EYE_X = 0.030
EYE_Y = 1.576
EYE_Z = 0.086
EYE_BALL_Z = 0.0765
EYE_BALL_RADIUS = 0.0118

# Shared face_mesh angular parameterization (u in [0,1] left->right, v in [0,1] forehead->chin)
# Chosen so eyes sit precisely at v ≈ 0.42 (y ≈ 1.576), mouth at v ≈ 0.72 (y ≈ 1.519).
FACE_THETA_MIN = 0.70
FACE_THETA_MAX = 2.59
FACE_PHI_HALF = 1.28

REQUIRED_AVATAR_MESH_NAMES: tuple[str, ...] = (
    "body_mesh",
    "face_mesh",
    "head_back_mesh",
    "eyes_sclera_mesh",
    "eyes_iris_mesh",
    "eyes_cornea_mesh",
    "eyelids_mesh",
    "eyebrows_mesh",
    "eyelashes_mesh",
)

NON_SKIN_AVATAR_MESH_TOKENS: tuple[str, ...] = (
    "eye",
    "iris",
    "cornea",
    "sclera",
    "brow",
    "lash",
    "eyelid",
)


# ---------------------------------------------------------------------------
# Color & geometry helpers
# ---------------------------------------------------------------------------

def hex_to_linear_rgba(hex_str: str, alpha: float = 1.0) -> list[float]:
    h = hex_str.lstrip("#")
    srgb = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]

    def to_lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return [round(to_lin(srgb[0]), 6), round(to_lin(srgb[1]), 6), round(to_lin(srgb[2]), 6), alpha]


def compute_vertex_normals(positions: np.ndarray, indices: np.ndarray) -> np.ndarray:
    """Compute area-weighted smooth vertex normals normalized to unit length."""
    normals = np.zeros_like(positions, dtype=np.float64)
    tris = indices.reshape(-1, 3)
    v0 = positions[tris[:, 0]].astype(np.float64)
    v1 = positions[tris[:, 1]].astype(np.float64)
    v2 = positions[tris[:, 2]].astype(np.float64)
    face_n = np.cross(v1 - v0, v2 - v0)
    np.add.at(normals, tris[:, 0], face_n)
    np.add.at(normals, tris[:, 1], face_n)
    np.add.at(normals, tris[:, 2], face_n)
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    bad = (lengths[:, 0] < 1e-9) | ~np.isfinite(lengths[:, 0])
    normals[bad] = np.array([0.0, 1.0, 0.0], dtype=np.float64)
    lengths[bad] = 1.0
    normals /= lengths
    return normals.astype(np.float32)


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def gaussian(x: np.ndarray, center: float, sigma: float) -> np.ndarray:
    return np.exp(-0.5 * ((x - center) / sigma) ** 2)


@dataclass
class MeshPart:
    positions: np.ndarray  # (N, 3) float32
    indices: np.ndarray  # (M,) uint32
    uvs: np.ndarray | None = None  # (N, 2) float32
    normals: np.ndarray | None = None  # (N, 3) float32

    def finalize_normals(self) -> np.ndarray:
        if self.normals is None:
            self.normals = compute_vertex_normals(self.positions, self.indices)
        else:
            n = self.normals.astype(np.float64)
            lens = np.linalg.norm(n, axis=1, keepdims=True)
            bad = lens[:, 0] < 1e-9
            n[bad] = np.array([0.0, 1.0, 0.0])
            lens[bad] = 1.0
            self.normals = (n / lens).astype(np.float32)
        return self.normals


def combine_parts(parts: list[MeshPart]) -> MeshPart:
    all_pos: list[np.ndarray] = []
    all_idx: list[np.ndarray] = []
    all_uv: list[np.ndarray] = []
    has_any_uv = any(p.uvs is not None for p in parts)
    offset = 0
    for p in parts:
        all_pos.append(p.positions.astype(np.float32))
        all_idx.append((p.indices.astype(np.uint32)) + offset)
        if has_any_uv:
            if p.uvs is not None:
                all_uv.append(p.uvs.astype(np.float32))
            else:
                all_uv.append(np.zeros((p.positions.shape[0], 2), dtype=np.float32))
        offset += p.positions.shape[0]
    pos = np.vstack(all_pos).astype(np.float32)
    idx = np.concatenate(all_idx).astype(np.uint32)
    uv = np.vstack(all_uv).astype(np.float32) if has_any_uv else None
    part = MeshPart(positions=pos, indices=idx, uvs=uv)
    part.finalize_normals()
    return part


def make_loft(
    rings: list[np.ndarray],
    cap_bottom: bool = False,
    cap_top: bool = False,
    closed_u: bool = True,
    flip_winding: bool = False,
    v_coords: list[float] | None = None,
) -> MeshPart:
    """Create a lofted triangle mesh through a list of rings, each shape (S, 3)."""
    num_rings = len(rings)
    segs = rings[0].shape[0]
    verts_list: list[np.ndarray] = []
    uvs_list: list[np.ndarray] = []

    col_count = segs + 1 if closed_u else segs
    for r_idx, ring in enumerate(rings):
        v_val = v_coords[r_idx] if v_coords is not None else r_idx / max(num_rings - 1, 1)
        if closed_u:
            ring_ext = np.vstack([ring, ring[0:1]])
            u_vals = np.linspace(0.0, 1.0, segs + 1, dtype=np.float32)
        else:
            ring_ext = ring
            u_vals = np.linspace(0.0, 1.0, segs, dtype=np.float32)
        verts_list.append(ring_ext.astype(np.float32))
        uvs_list.append(np.column_stack([u_vals, np.full_like(u_vals, v_val)]))

    positions = np.vstack(verts_list).astype(np.float32)
    uvs = np.vstack(uvs_list).astype(np.float32)
    tris: list[tuple[int, int, int]] = []

    for r in range(num_rings - 1):
        row0 = r * col_count
        row1 = (r + 1) * col_count
        for s in range(col_count - 1):
            a = row0 + s
            b = row0 + s + 1
            c = row1 + s
            d = row1 + s + 1
            if flip_winding:
                tris.append((a, c, b))
                tris.append((b, c, d))
            else:
                tris.append((a, b, c))
                tris.append((b, d, c))

    extra_pos: list[np.ndarray] = []
    extra_uv: list[np.ndarray] = []
    next_idx = positions.shape[0]

    if cap_bottom:
        center = rings[0].mean(axis=0).astype(np.float32)
        c_idx = next_idx
        next_idx += 1
        extra_pos.append(center[None, :])
        extra_uv.append(np.array([[0.5, 0.0]], dtype=np.float32))
        for s in range(segs):
            a = s
            b = s + 1 if closed_u else (s + 1) % segs
            if flip_winding:
                tris.append((c_idx, a, b))
            else:
                tris.append((c_idx, b, a))

    if cap_top:
        center = rings[-1].mean(axis=0).astype(np.float32)
        c_idx = next_idx
        next_idx += 1
        extra_pos.append(center[None, :])
        extra_uv.append(np.array([[0.5, 1.0]], dtype=np.float32))
        row_last = (num_rings - 1) * col_count
        for s in range(segs):
            a = row_last + s
            b = row_last + (s + 1 if closed_u else (s + 1) % segs)
            if flip_winding:
                tris.append((c_idx, b, a))
            else:
                tris.append((c_idx, a, b))

    if extra_pos:
        positions = np.vstack([positions, *extra_pos]).astype(np.float32)
        uvs = np.vstack([uvs, *extra_uv]).astype(np.float32)

    indices = np.array(tris, dtype=np.uint32).reshape(-1)
    part = MeshPart(positions=positions, indices=indices, uvs=uvs)
    part.finalize_normals()
    return part


def interp_profile(y_vals: np.ndarray, keyframes: list[tuple[float, ...]]) -> np.ndarray:
    """Linearly interpolate multi-column profile keyframes keyed by column 0 (y)."""
    arr = np.array(keyframes, dtype=np.float64)
    ys = arr[:, 0]
    cols = [np.interp(y_vals, ys, arr[:, i]) for i in range(1, arr.shape[1])]
    return np.column_stack(cols)


def make_ellipse_ring(
    cx: float,
    cy: float,
    cz: float,
    rx: float,
    rz: float,
    segs: int = 32,
    front_bulge: float = 0.0,
    bust_bulge: float = 0.0,
    back_indent: float = 0.0,
    pleat_amp: float = 0.0,
    pleat_count: int = 20,
    pleat_phase: float = 0.0,
) -> np.ndarray:
    """Create a horizontal ring with CCW winding viewed from +Y so normals face outward."""
    # Angle starting at +Z going toward +X: x = sin(t), z = cos(t)
    # Going from +Z -> +X -> -Z -> -X produces outward normals in make_loft when ascending y.
    t = np.linspace(0.0, 2.0 * math.pi, segs, endpoint=False)
    sin_t = np.sin(t)
    cos_t = np.cos(t)

    r_mod = np.ones_like(t)
    if pleat_amp > 0.0:
        r_mod += pleat_amp * np.sin(pleat_count * t + pleat_phase)

    x = rx * sin_t * r_mod + cx
    z = rz * cos_t * r_mod + cz

    if front_bulge != 0.0:
        z += front_bulge * np.maximum(cos_t, 0.0) ** 2
    if bust_bulge != 0.0:
        # Twin gentle bust lobes around +/- 28 deg front
        lobe_l = np.exp(-0.5 * ((t - 0.48) / 0.34) ** 2)
        lobe_r = np.exp(-0.5 * ((t - (2.0 * math.pi - 0.48)) / 0.34) ** 2)
        z += bust_bulge * (lobe_l + lobe_r)
    if back_indent != 0.0:
        z += back_indent * np.maximum(-cos_t, 0.0) ** 4

    y = np.full_like(t, cy)
    return np.column_stack([x, y, z]).astype(np.float32)


def make_tube(
    points: np.ndarray,
    radii: np.ndarray,
    segs: int = 16,
    cap_start: bool = True,
    cap_end: bool = True,
    scale_x: float = 1.0,
    scale_z: float = 1.0,
) -> MeshPart:
    """Create a smooth tube swept along a 3D polyline using parallel transport frames."""
    n_pts = len(points)
    tangents = np.zeros_like(points, dtype=np.float64)
    tangents[0] = points[1] - points[0]
    tangents[-1] = points[-1] - points[-2]
    if n_pts > 2:
        tangents[1:-1] = points[2:] - points[:-2]
    tangents /= np.maximum(np.linalg.norm(tangents, axis=1, keepdims=True), 1e-8)

    # Initial normal orthogonal to tangents[0]
    ref = np.array([0.0, 0.0, 1.0]) if abs(tangents[0, 2]) < 0.85 else np.array([1.0, 0.0, 0.0])
    normal = np.cross(ref, tangents[0])
    normal /= np.linalg.norm(normal)

    rings: list[np.ndarray] = []
    t = np.linspace(0.0, 2.0 * math.pi, segs, endpoint=False)
    for i in range(n_pts):
        if i > 0:
            axis = np.cross(tangents[i - 1], tangents[i])
            sin_a = np.linalg.norm(axis)
            cos_a = float(np.clip(np.dot(tangents[i - 1], tangents[i]), -1.0, 1.0))
            if sin_a > 1e-6:
                axis /= sin_a
                angle = math.atan2(sin_a, cos_a)
                # Rodrigues rotation
                normal = (
                    normal * math.cos(angle)
                    + np.cross(axis, normal) * math.sin(angle)
                    + axis * np.dot(axis, normal) * (1.0 - math.cos(angle))
                )
            normal = normal - tangents[i] * np.dot(normal, tangents[i])
            normal /= max(np.linalg.norm(normal), 1e-8)

        binormal = np.cross(tangents[i], normal)
        r = radii[i]
        ring = (
            points[i][None, :]
            + (np.cos(t)[:, None] * (r * scale_x)) * normal[None, :]
            + (np.sin(t)[:, None] * (r * scale_z)) * binormal[None, :]
        )
        rings.append(ring.astype(np.float32))

    return make_loft(rings, cap_bottom=cap_start, cap_top=cap_end, closed_u=True, flip_winding=False)


def make_uv_sphere(
    center: tuple[float, float, float],
    radii: tuple[float, float, float],
    u_segs: int = 20,
    v_segs: int = 14,
    theta_min: float = 0.0,
    theta_max: float = math.pi,
    phi_min: float = 0.0,
    phi_max: float = 2.0 * math.pi,
    closed_phi: bool = True,
) -> MeshPart:
    """Create a sphere or spherical patch; phi=0 is +Z, phi=pi/2 is +X."""
    cx, cy, cz = center
    rx, ry, rz = radii
    rings: list[np.ndarray] = []
    # Build from bottom (theta_max) to top (theta_min) so loft winding faces outward
    thetas = np.linspace(theta_max, theta_min, v_segs + 1)
    phis = np.linspace(phi_min, phi_max, u_segs, endpoint=not closed_phi)
    for th in thetas:
        st = max(math.sin(th), 1e-4)
        ct = math.cos(th)
        x = cx + rx * st * np.sin(phis)
        y = cy + ry * ct * np.ones_like(phis)
        z = cz + rz * st * np.cos(phis)
        rings.append(np.column_stack([x, y, z]).astype(np.float32))
    return make_loft(rings, cap_bottom=False, cap_top=False, closed_u=closed_phi, flip_winding=False)


def make_box(
    center: tuple[float, float, float],
    size: tuple[float, float, float],
) -> MeshPart:
    """Create an axis-aligned box with sharp face normals (24 verts, 36 indices)."""
    cx, cy, cz = center
    hx, hy, hz = size[0] * 0.5, size[1] * 0.5, size[2] * 0.5
    faces = [
        # (normal, 4 CCW corners)
        ((0, 0, 1), [(-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz)]),
        ((0, 0, -1), [(hx, -hy, -hz), (-hx, -hy, -hz), (-hx, hy, -hz), (hx, hy, -hz)]),
        ((1, 0, 0), [(hx, -hy, hz), (hx, -hy, -hz), (hx, hy, -hz), (hx, hy, hz)]),
        ((-1, 0, 0), [(-hx, -hy, -hz), (-hx, -hy, hz), (-hx, hy, hz), (-hx, hy, -hz)]),
        ((0, 1, 0), [(-hx, hy, hz), (hx, hy, hz), (hx, hy, -hz), (-hx, hy, -hz)]),
        ((0, -1, 0), [(-hx, -hy, -hz), (hx, -hy, -hz), (hx, -hy, hz), (-hx, -hy, hz)]),
    ]
    pos_list = []
    norm_list = []
    uv_list = []
    idx_list = []
    for f_i, (n, corners) in enumerate(faces):
        base = f_i * 4
        for x, y, z in corners:
            pos_list.append([cx + x, cy + y, cz + z])
            norm_list.append(list(n))
        uv_list.extend([[0, 1], [1, 1], [1, 0], [0, 0]])
        idx_list.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return MeshPart(
        positions=np.array(pos_list, dtype=np.float32),
        indices=np.array(idx_list, dtype=np.uint32),
        uvs=np.array(uv_list, dtype=np.float32),
        normals=np.array(norm_list, dtype=np.float32),
    )


def make_torus_arc(
    center: tuple[float, float, float],
    major_rx: float,
    major_rz: float,
    minor_r: float,
    major_segs: int = 32,
    minor_segs: int = 10,
    phi_start: float = 0.0,
    phi_end: float = 2.0 * math.pi,
    closed: bool = True,
    tilt_x: float = 0.0,
    dip_front: float = 0.0,
) -> MeshPart:
    cx, cy, cz = center
    phis = np.linspace(phi_start, phi_end, major_segs, endpoint=not closed)
    pts = []
    for p in phis:
        x = cx + major_rx * math.sin(p)
        z = cz + major_rz * math.cos(p)
        y = cy + math.cos(p) * tilt_x - max(math.cos(p), 0.0) ** 1.4 * dip_front
        pts.append([x, y, z])
    pts_arr = np.array(pts, dtype=np.float64)
    if closed:
        pts_arr = np.vstack([pts_arr, pts_arr[0:1]])
    radii = np.full(len(pts_arr), minor_r, dtype=np.float64)
    return make_tube(pts_arr, radii, segs=minor_segs, cap_start=not closed, cap_end=not closed)


# ---------------------------------------------------------------------------
# Canonical MorphTarget deformation (shared identically by body + clothing)
# ---------------------------------------------------------------------------

def compute_morph_field_deltas(ref_positions: np.ndarray, is_head_attachment: bool = False) -> dict[str, np.ndarray]:
    """Compute symmetric full-span [0 -> 1] POSITION deltas centered at weight=0.5 (reference).

    Applying base = ref_pos - 0.5 * sum(delta_k) guarantees that at canonical neutral
    morphWeights = {all 0.5}, the deformed mesh equals ref_pos with zero clipping across
    body_mesh, face_mesh, eyes_mesh, and all 4 morphable garments.
    """
    pos = ref_positions.astype(np.float64)
    x = pos[:, 0]
    y = pos[:, 1]
    z = pos[:, 2]

    deltas: dict[str, np.ndarray] = {}

    if is_head_attachment:
        # Keep face/eyes rigidly attached to head while tracking height scaling
        for key in MORPH_TARGET_KEYS:
            if key == "morph_height_scale":
                d = np.zeros_like(pos)
                d[:, 1] = 0.14 * y
                deltas[key] = d
            else:
                deltas[key] = np.zeros_like(pos)
        return deltas

    # Torso mask smoothly excludes far forearms/hands & lower shins
    torso_x_mask = 1.0 - smoothstep(0.18, 0.25, np.abs(x))
    # Arm root mask for shoulder widening so arms shift cleanly with shoulders
    upper_arm_mask = smoothstep(1.24, 1.38, y) * (1.0 - smoothstep(1.42, 1.49, y))

    # 1. morph_chest_scale: radial X/Z fullness centered around bust/chest (y=1.24)
    chest_w = gaussian(y, 1.24, 0.085) * torso_x_mask
    d_chest = np.zeros_like(pos)
    d_chest[:, 0] = 0.26 * chest_w * x
    d_chest[:, 2] = 0.30 * chest_w * z
    deltas["morph_chest_scale"] = d_chest

    # 2. morph_waist_scale: radial X/Z centered at waist (y=1.06)
    waist_w = gaussian(y, 1.06, 0.080) * torso_x_mask
    d_waist = np.zeros_like(pos)
    d_waist[:, 0] = 0.32 * waist_w * x
    d_waist[:, 2] = 0.30 * waist_w * z
    deltas["morph_waist_scale"] = d_waist

    # 3. morph_hip_scale: radial X/Z centered at hips/pelvis (y=0.88)
    hip_w = gaussian(y, 0.88, 0.115) * torso_x_mask
    d_hip = np.zeros_like(pos)
    d_hip[:, 0] = 0.28 * hip_w * x
    d_hip[:, 2] = 0.26 * hip_w * z
    deltas["morph_hip_scale"] = d_hip

    # 4. morph_shoulder_width: lateral X widening across upper torso & arm roots
    shoulder_torso_w = gaussian(y, 1.35, 0.085)
    shoulder_arm_w = upper_arm_mask
    shoulder_w = np.maximum(shoulder_torso_w, shoulder_arm_w) * (1.0 - smoothstep(1.42, 1.47, y))
    # Also carry outer arms slightly horizontally so sleeves/arms stay aligned
    arm_carry = smoothstep(0.16, 0.21, np.abs(x)) * smoothstep(0.68, 1.28, y) * (1.0 - smoothstep(1.42, 1.47, y))
    d_shoulder = np.zeros_like(pos)
    d_shoulder[:, 0] = 0.26 * shoulder_w * x + 0.024 * np.sign(x) * arm_carry * (1.0 - shoulder_w)
    deltas["morph_shoulder_width"] = d_shoulder

    # 5. morph_height_scale: vertical scaling anchored at floor y=0.0 (±7%)
    d_height = np.zeros_like(pos)
    d_height[:, 1] = 0.14 * y
    deltas["morph_height_scale"] = d_height

    return deltas


def build_morphed_mesh(part: MeshPart, is_head_attachment: bool = False) -> tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]:
    """Convert a reference-pose MeshPart into (base_part, {key: (pos_delta, norm_delta)})."""
    pos_deltas_f64 = compute_morph_field_deltas(part.positions, is_head_attachment=is_head_attachment)
    base_pos_f64 = part.positions.astype(np.float64) - 0.5 * sum(pos_deltas_f64.values())
    base_pos = base_pos_f64.astype(np.float32)
    base_normals = compute_vertex_normals(base_pos, part.indices)

    base_part = MeshPart(
        positions=base_pos,
        indices=part.indices,
        uvs=part.uvs,
        normals=base_normals,
    )

    targets: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for key in MORPH_TARGET_KEYS:
        dp = pos_deltas_f64[key].astype(np.float32)
        if float(np.max(np.abs(dp))) > 1e-7:
            tn = compute_vertex_normals(base_pos + dp, part.indices)
            dn = (tn - base_normals).astype(np.float32)
        else:
            dn = np.zeros_like(base_normals, dtype=np.float32)
        targets[key] = (dp, dn)

    return base_part, targets


# ---------------------------------------------------------------------------
# Reference anatomical profile helpers (shared by body & garments)
# ---------------------------------------------------------------------------

TORSO_KEYFRAMES: list[tuple[float, ...]] = [
    # (y, rx, rz, cz, bust_bulge, front_bulge, back_indent)
    (0.76, 0.085, 0.072, -0.005, 0.000, 0.000, 0.000),
    (0.81, 0.145, 0.098, -0.008, 0.000, 0.000, 0.004),
    (0.88, 0.164, 0.110, -0.010, 0.000, 0.004, 0.008),  # Hips
    (0.95, 0.150, 0.099, -0.006, 0.000, 0.004, 0.002),
    (1.01, 0.122, 0.086, 0.000, 0.000, 0.003, -0.004),
    (1.06, 0.112, 0.081, 0.004, 0.000, 0.002, -0.006),  # Waist
    (1.13, 0.124, 0.088, 0.004, 0.006, 0.002, -0.004),
    (1.20, 0.138, 0.098, 0.004, 0.022, 0.004, 0.000),
    (1.24, 0.144, 0.102, 0.002, 0.028, 0.004, 0.002),  # Bust / chest
    (1.29, 0.148, 0.098, -0.002, 0.014, 0.002, 0.003),
    (1.34, 0.168, 0.086, -0.004, 0.000, 0.002, 0.002),
    (1.38, 0.180, 0.074, -0.006, 0.000, 0.000, 0.000),  # Shoulder slope
    (1.40, 0.102, 0.062, -0.006, 0.000, 0.000, 0.000),
    (1.415, 0.056, 0.054, -0.004, 0.000, 0.000, 0.000),  # Neck base
    (1.455, 0.049, 0.048, -0.002, 0.000, 0.000, 0.000),
    (1.495, 0.050, 0.050, 0.002, 0.000, 0.000, 0.000),  # Neck top
]

LEG_KEYFRAMES: list[tuple[float, ...]] = [
    # (y, cx_abs, cz, rx, rz)
    (0.065, 0.078, -0.008, 0.036, 0.040),
    (0.110, 0.078, -0.010, 0.037, 0.041),
    (0.200, 0.078, -0.012, 0.046, 0.049),
    (0.300, 0.077, -0.012, 0.056, 0.059),  # Calf
    (0.390, 0.076, -0.004, 0.052, 0.053),
    (0.460, 0.076, 0.002, 0.049, 0.051),  # Knee
    (0.560, 0.078, 0.000, 0.063, 0.067),
    (0.680, 0.080, -0.003, 0.076, 0.080),  # Thigh
    (0.790, 0.081, -0.006, 0.082, 0.086),
    (0.840, 0.080, -0.008, 0.078, 0.082),
]


def build_arm_polyline(side: float) -> tuple[np.ndarray, np.ndarray]:
    """Return polyline points and radii for one arm (side = +1 left, -1 right)."""
    pts = np.array(
        [
            [side * 0.168, 1.355, -0.006],
            [side * 0.198, 1.335, -0.008],
            [side * 0.218, 1.240, -0.012],
            [side * 0.236, 1.115, -0.012],  # Elbow
            [side * 0.250, 0.990, 0.002],
            [side * 0.262, 0.865, 0.016],
            [side * 0.267, 0.805, 0.022],  # Wrist
            [side * 0.273, 0.745, 0.026],  # Palm
            [side * 0.274, 0.700, 0.028],  # Fingertips
        ],
        dtype=np.float64,
    )
    radii = np.array([0.050, 0.049, 0.042, 0.036, 0.034, 0.027, 0.023, 0.028, 0.016], dtype=np.float64)
    return pts, radii


def _encode_png_rgba(rgba: np.ndarray) -> bytes:
    """Encode an (H, W, 4) uint8 numpy array into a valid PNG byte stream using stdlib zlib."""
    height, width, channels = rgba.shape
    assert channels == 4 and rgba.dtype == np.uint8

    def chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    raw_rows = np.concatenate(
        [np.zeros((height, 1), dtype=np.uint8), rgba.reshape(height, width * 4)],
        axis=1,
    ).tobytes()
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_rows, level=9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def generate_iris_png(size: int = 256) -> bytes:
    """Generate a realistic dark-brown iris + limbal ring + pupil procedural PNG texture."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float64)
    cx = (size - 1) * 0.5
    cy = (size - 1) * 0.5
    nx = (xx - cx) / (size * 0.5)
    ny = (yy - cy) / (size * 0.5)
    r = np.sqrt(nx * nx + ny * ny)
    angle = np.arctan2(ny, nx)

    # Radial iris stroma fibers (deterministic multi-frequency angular waves)
    fibers = (
        0.5
        + 0.24 * np.sin(angle * 34.0 + 1.8 * r)
        + 0.14 * np.cos(angle * 61.0 - 4.2 * r)
        + 0.08 * np.sin(angle * 107.0 + 7.5 * r)
        + 0.04 * np.cos(angle * 19.0 + 0.5)
    )
    fibers = np.clip(fibers, 0.0, 1.0)

    # Concentric color bands: pupil -> warm amber-brown collarette -> deep espresso -> dark limbal ring
    pupil_mask = smoothstep(0.28, 0.34, r)  # 0 inside pupil, 1 outside
    collarette = np.exp(-0.5 * ((r - 0.44) / 0.11) ** 2)
    limbal = smoothstep(0.80, 0.96, r)

    # Base espresso brown RGB (linear-feel sRGB values)
    base_r = 76.0 + 58.0 * fibers * (0.45 + 0.55 * collarette)
    base_g = 46.0 + 38.0 * fibers * (0.38 + 0.62 * collarette)
    base_b = 28.0 + 20.0 * fibers * (0.32 + 0.68 * collarette)

    # Deepen outer limbal ring for lifelike eye definition
    base_r = base_r * (1.0 - 0.68 * limbal) + 24.0 * limbal
    base_g = base_g * (1.0 - 0.70 * limbal) + 16.0 * limbal
    base_b = base_b * (1.0 - 0.70 * limbal) + 12.0 * limbal

    # Dark inner pupil
    pupil_r = 12.0
    pupil_g = 10.0
    pupil_b = 11.0
    out_r = pupil_r * (1.0 - pupil_mask) + base_r * pupil_mask
    out_g = pupil_g * (1.0 - pupil_mask) + base_g * pupil_mask
    out_b = pupil_b * (1.0 - pupil_mask) + base_b * pupil_mask

    # Soft subtle upper-eyelid ambient shadow for depth
    top_shadow = 1.0 - 0.24 * smoothstep(-0.1, -0.95, ny)
    out_r *= top_shadow
    out_g *= top_shadow
    out_b *= top_shadow

    # Crisp soft alpha edge right at iris circumference
    alpha = (1.0 - smoothstep(0.95, 1.0, r)) * 255.0

    rgba = np.stack(
        [
            np.clip(out_r, 0, 255).astype(np.uint8),
            np.clip(out_g, 0, 255).astype(np.uint8),
            np.clip(out_b, 0, 255).astype(np.uint8),
            np.clip(alpha, 0, 255).astype(np.uint8),
        ],
        axis=-1,
    )
    return _encode_png_rgba(rgba)


def _eval_face_point(u: float, v: float) -> tuple[float, float, float]:
    """Evaluate anatomical front face position for normalized glTF UV (u, v) in [0,1].

    u=0.5 midline, v=0.0 forehead top, v=0.42 eyes, v=0.57 nose tip, v=0.72 mouth, v=1.0 chin.
    """
    theta = FACE_THETA_MIN + v * (FACE_THETA_MAX - FACE_THETA_MIN)
    phi = -FACE_PHI_HALF + u * (2.0 * FACE_PHI_HALF)
    st = math.sin(theta)
    ct = math.cos(theta)
    sp = math.sin(phi)
    cp = math.cos(phi)

    # Smooth mandibular jawline taper toward chin
    jaw_t = max(0.0, (v - 0.56) / 0.44)
    jaw_taper = 1.0 - 0.25 * (jaw_t ** 1.48)
    # Subtle temple inward plane near upper-outer corners
    temple_flat = 1.0 - 0.032 * math.exp(-0.5 * ((v - 0.26) / 0.14) ** 2) * (abs(u - 0.5) * 2.0) ** 2

    x = HEAD_RX * 1.005 * jaw_taper * temple_flat * st * sp
    y = HEAD_CENTER_Y + HEAD_RY * 1.005 * ct
    z = -0.002 + HEAD_RZ * 1.005 * st * cp

    du = u - 0.5
    au = abs(du)

    # 1. Subtle forehead convexity & supraorbital brow ridge (v ≈ 0.345)
    brow_arch_v = 0.338 + 0.018 * ((au - 0.14) / 0.12) ** 2
    brow_ridge = (
        math.exp(-0.5 * ((v - brow_arch_v) / 0.032) ** 2)
        * math.exp(-0.5 * ((au - 0.15) / 0.105) ** 2)
    )
    glabella_dip = math.exp(-0.5 * (du / 0.04) ** 2) * math.exp(-0.5 * ((v - 0.365) / 0.032) ** 2)
    z += 0.0036 * brow_ridge - 0.0014 * glabella_dip

    # 2. Recessed eye sockets (orbital cavities centered at u=0.35 / 0.65, v=0.42)
    # Deep enough that sclera/iris/cornea sit naturally inside without skin clipping.
    for eu in (0.35, 0.65):
        ed_u = (u - eu) / 0.056
        ed_v = (v - 0.420) / 0.038
        dist2 = ed_u * ed_u + ed_v * ed_v
        socket_pit = math.exp(-0.5 * dist2 * 1.15)
        orbital_rim = math.exp(-0.5 * ((math.sqrt(dist2) - 1.55) / 0.45) ** 2)
        z -= 0.0128 * socket_pit
        z += 0.0018 * orbital_rim

    # 3. Nose bridge, dorsal profile, rounded nasal tip, alae wings & recessed nostrils
    bridge_width = 0.036 + 0.020 * smoothstep(0.39, 0.565, np.array([v]))[0]
    bridge_u = math.exp(-0.5 * (du / bridge_width) ** 2)
    bridge_v_env = float(smoothstep(0.34, 0.44, np.array([v]))[0]) * float(1.0 - smoothstep(0.565, 0.625, np.array([v]))[0])
    bridge_height = 0.0046 + 0.0068 * float(smoothstep(0.39, 0.56, np.array([v]))[0])
    nose_tip = math.exp(-0.5 * (du / 0.044) ** 2) * math.exp(-0.5 * ((v - 0.570) / 0.038) ** 2)
    z += bridge_height * bridge_u * bridge_v_env + 0.0054 * nose_tip

    # Alae (nostril wings) & subtle recessed nostril openings (비공 음영)
    for side in (-1.0, 1.0):
        ala = math.exp(-0.5 * ((u - (0.5 + side * 0.052)) / 0.026) ** 2) * math.exp(-0.5 * ((v - 0.580) / 0.022) ** 2)
        nostril = math.exp(-0.5 * ((u - (0.5 + side * 0.030)) / 0.015) ** 2) * math.exp(-0.5 * ((v - 0.602) / 0.014) ** 2)
        z += 0.0052 * ala - 0.0050 * nostril
        x += side * 0.0020 * ala

    # Columella micro-ridge
    columella = math.exp(-0.5 * (du / 0.012) ** 2) * math.exp(-0.5 * ((v - 0.598) / 0.018) ** 2)
    z += 0.0018 * columella

    # 4. Zygomatic cheekbones (광대뼈) & soft buccal hollow
    for side in (-1.0, 1.0):
        cheek_bone = math.exp(-0.5 * ((u - (0.5 + side * 0.205)) / 0.095) ** 2) * math.exp(-0.5 * ((v - 0.525) / 0.068) ** 2)
        cheek_hollow = math.exp(-0.5 * ((u - (0.5 + side * 0.235)) / 0.085) ** 2) * math.exp(-0.5 * ((v - 0.675) / 0.085) ** 2)
        z += 0.0046 * cheek_bone - 0.0022 * cheek_hollow
        x += side * 0.0018 * cheek_bone

    # 5. Philtrum groove (인중) & subtle philtral columns
    philtrum_v = math.exp(-0.5 * ((v - 0.648) / 0.032) ** 2)
    philtrum_groove = math.exp(-0.5 * (du / 0.012) ** 2) * philtrum_v
    philtrum_col = (
        math.exp(-0.5 * ((au - 0.022) / 0.009) ** 2) * philtrum_v
    )
    z += -0.0024 * philtrum_groove + 0.0013 * philtrum_col

    # 6. Sculpted upper lip (Cupid's bow) + oral fissure + fuller lower lip centered at v ≈ 0.72
    lip_env_u = math.exp(-0.5 * (du / 0.084) ** 2)
    cupids_bow = 1.0 - 0.26 * math.exp(-0.5 * (du / 0.014) ** 2)
    upper_lip = math.exp(-0.5 * ((v - 0.698) / 0.016) ** 2) * lip_env_u * cupids_bow
    oral_fissure = math.exp(-0.5 * ((v - 0.719) / 0.0075) ** 2) * math.exp(-0.5 * (du / 0.095) ** 2)
    lower_lip = math.exp(-0.5 * ((v - 0.740) / 0.020) ** 2) * math.exp(-0.5 * (du / 0.072) ** 2)
    mouth_corners = (
        math.exp(-0.5 * ((au - 0.096) / 0.016) ** 2)
        * math.exp(-0.5 * ((v - 0.718) / 0.015) ** 2)
    )
    z += 0.0056 * upper_lip - 0.0026 * oral_fissure + 0.0070 * lower_lip - 0.0020 * mouth_corners

    # 7. Labiomental fold (입술 아래 홈) & sculpted chin projection
    labiomental = math.exp(-0.5 * ((v - 0.790) / 0.024) ** 2) * math.exp(-0.5 * (du / 0.068) ** 2)
    chin_pad = math.exp(-0.5 * ((v - 0.875) / 0.052) ** 2) * math.exp(-0.5 * (du / 0.082) ** 2)
    z += -0.0026 * labiomental + 0.0054 * chin_pad

    return x, y, z


def _make_ear(side: float) -> MeshPart:
    """Build an anatomical outer ear (helix ridge, concha cup, earlobe) centered near EAR_X/Y/Z."""
    parts: list[MeshPart] = []
    # Main sculpted pinna base cup (flattened ellipsoid tucked slightly into cranium side)
    pinna = make_uv_sphere(
        (side * (EAR_X - 0.003), EAR_Y + 0.001, EAR_Z - 0.002),
        (0.0095, 0.0255, 0.0155),
        u_segs=16,
        v_segs=12,
    )
    # Slightly push front side slightly outward for natural forward ear flare
    p_pos = pinna.positions.copy()
    back_flare = np.clip((-p_pos[:, 2] + EAR_Z) / 0.018, 0.0, 1.0)
    p_pos[:, 0] += side * 0.0045 * back_flare
    pinna.positions = p_pos
    pinna.finalize_normals()
    parts.append(pinna)

    # Outer C-shaped helix rim wrapping around top, rear, and lower earlobe
    angles = np.linspace(-0.55, 3.65, 20)
    helix_pts = []
    helix_radii = []
    for i, ang in enumerate(angles):
        t = i / (len(angles) - 1)
        hz = EAR_Z + 0.002 - 0.0145 * math.cos(ang * 0.82 - 0.55)
        hy = EAR_Y + 0.002 + 0.0255 * math.sin(ang * 0.82 - 0.55)
        hx = side * (EAR_X + 0.0042 + 0.0032 * max(-math.cos(ang * 0.82 - 0.55), 0.0))
        helix_pts.append([hx, hy, hz])
        helix_radii.append(0.0032 + 0.0014 * math.sin(t * math.pi))
    parts.append(make_tube(np.array(helix_pts, dtype=np.float64), np.array(helix_radii, dtype=np.float64), segs=10))

    # Soft rounded earlobe aligned with acc_stud_01 attachment
    parts.append(
        make_uv_sphere(
            (side * (EAR_X + 0.002), EAR_Y - 0.014, EAR_Z + 0.002),
            (0.0075, 0.0105, 0.0090),
            u_segs=14,
            v_segs=10,
        )
    )
    return combine_parts(parts)


def _make_sculpted_hand(side: float) -> MeshPart:
    """Build a sculpted palm + 5 relaxed tapered fingers attached seamlessly at wrist (y=0.805)."""
    parts: list[MeshPart] = []
    wrist = np.array([side * 0.267, 0.805, 0.022], dtype=np.float64)

    # Flattened anatomical palm
    palm_rings = [
        make_ellipse_ring(wrist[0], 0.806, wrist[2], 0.023, 0.019, segs=16),
        make_ellipse_ring(side * 0.270, 0.782, 0.025, 0.032, 0.016, segs=16),
        make_ellipse_ring(side * 0.273, 0.752, 0.027, 0.037, 0.015, segs=16),
        make_ellipse_ring(side * 0.273, 0.735, 0.027, 0.034, 0.013, segs=16),
    ]
    parts.append(make_loft(palm_rings, cap_bottom=True, cap_top=True))

    # 4 fingers (index, middle, ring, pinky) in gentle natural relaxed curve
    finger_specs = [
        # (z_offset, x_offset, length, base_r)
        (0.024, -0.004, 0.068, 0.0076),  # Index
        (0.008, -0.001, 0.075, 0.0078),  # Middle
        (-0.009, 0.001, 0.069, 0.0072),  # Ring
        (-0.024, 0.002, 0.055, 0.0062),  # Pinky
    ]
    for z_off, x_off, length, base_r in finger_specs:
        pts = np.array(
            [
                [side * (0.273 + x_off), 0.738, 0.027 + z_off],
                [side * (0.272 + x_off * 0.6), 0.738 - length * 0.42, 0.027 + z_off * 1.02],
                [side * (0.266 + x_off * 0.4), 0.738 - length * 0.78, 0.027 + z_off * 1.00],
                [side * (0.260 + x_off * 0.3), 0.738 - length, 0.027 + z_off * 0.96],
            ],
            dtype=np.float64,
        )
        radii = np.array([base_r, base_r * 0.90, base_r * 0.80, base_r * 0.60], dtype=np.float64)
        parts.append(make_tube(pts, radii, segs=8, cap_start=True, cap_end=True))

    # Thumb angled softly forward/inward
    thumb_pts = np.array(
        [
            [side * 0.268, 0.782, 0.039],
            [side * 0.262, 0.760, 0.054],
            [side * 0.256, 0.738, 0.062],
            [side * 0.251, 0.722, 0.064],
        ],
        dtype=np.float64,
    )
    thumb_r = np.array([0.0108, 0.0092, 0.0080, 0.0062], dtype=np.float64)
    parts.append(make_tube(thumb_pts, thumb_r, segs=8, cap_start=True, cap_end=True))
    return combine_parts(parts)


def _make_front_eye_cap(
    center: tuple[float, float, float],
    radius: float,
    theta_max: float,
    u_segs: int = 24,
    v_segs: int = 12,
    planar_uv: bool = False,
) -> MeshPart:
    """Create a spherical cap facing +Z centered at `center`. If planar_uv=True, maps disc to [0,1] UV."""
    cx, cy, cz = center
    rings: list[np.ndarray] = []
    # Rings from outer rim (theta_max) toward front pole (+Z, theta -> 0)
    thetas = np.linspace(theta_max, 0.004, v_segs + 1)
    angles = np.linspace(0.0, 2.0 * math.pi, u_segs, endpoint=False)
    for th in thetas:
        st = math.sin(th)
        ct = math.cos(th)
        x = cx + radius * st * np.sin(angles)
        y = cy + radius * st * np.cos(angles)
        z = cz + radius * ct * np.ones_like(angles)
        rings.append(np.column_stack([x, y, z]).astype(np.float32))

    # Build with outward (+Z) winding and explicit planar UVs
    num_rings = len(rings)
    cols = u_segs + 1
    pos_list: list[np.ndarray] = []
    uv_list: list[np.ndarray] = []
    max_r = max(radius * math.sin(theta_max), 1e-6)
    for r_i, ring in enumerate(rings):
        ring_ext = np.vstack([ring, ring[0:1]])
        pos_list.append(ring_ext)
        if planar_uv:
            u_coord = 0.5 + (ring_ext[:, 0] - cx) / (2.0 * max_r)
            v_coord = 0.5 - (ring_ext[:, 1] - cy) / (2.0 * max_r)
            uv_list.append(np.column_stack([np.clip(u_coord, 0.0, 1.0), np.clip(v_coord, 0.0, 1.0)]).astype(np.float32))
        else:
            u_vals = np.linspace(0.0, 1.0, cols, dtype=np.float32)
            v_vals = np.full(cols, r_i / max(num_rings - 1, 1), dtype=np.float32)
            uv_list.append(np.column_stack([u_vals, v_vals]))

    positions = np.vstack(pos_list).astype(np.float32)
    uvs = np.vstack(uv_list).astype(np.float32)
    tris: list[tuple[int, int, int]] = []
    for r_i in range(num_rings - 1):
        row0 = r_i * cols
        row1 = (r_i + 1) * cols
        for s in range(u_segs):
            a = row0 + s
            b = row0 + s + 1
            c = row1 + s
            d = row1 + s + 1
            # CCW facing +Z as angle goes +Y -> +X -> -Y -> -X (clockwise in XY -> flip!)
            tris.append((a, c, b))
            tris.append((b, c, d))

    # Pole cap
    pole_idx = positions.shape[0]
    positions = np.vstack([positions, np.array([[cx, cy, cz + radius]], dtype=np.float32)])
    uvs = np.vstack([uvs, np.array([[0.5, 0.5]], dtype=np.float32)])
    last_row = (num_rings - 1) * cols
    for s in range(u_segs):
        tris.append((last_row + s, pole_idx, last_row + s + 1))

    part = MeshPart(positions=positions, indices=np.array(tris, dtype=np.uint32).reshape(-1), uvs=uvs)
    part.finalize_normals()
    return part


def _build_eyelids_with_blink() -> tuple[MeshPart, np.ndarray]:
    """Build upper & lower sculpted almond eyelids around both eyes and compute morph_blink delta."""
    parts: list[MeshPart] = []
    blink_deltas: list[np.ndarray] = []

    r_outer = EYE_BALL_RADIUS + 0.00160
    u_segs = 24
    v_segs = 6

    for side in (-1.0, 1.0):
        cx = side * EYE_X
        cy = EYE_Y
        cz = EYE_BALL_Z

        # Upper lid: open arch -> swept down to close smoothly over pupil for morph_blink
        u_vals = np.linspace(-1.0, 1.0, u_segs + 1)
        for is_upper in (True, False):
            # Parameterize angular height from outer socket edge toward eyelid margin
            open_pos: list[list[float]] = []
            closed_pos: list[list[float]] = []
            uv_list: list[list[float]] = []
            tris: list[tuple[int, int, int]] = []
            cols = u_segs + 1

            for vi in range(v_segs + 1):
                vt = vi / v_segs  # 0 = socket brow/cheek root, 1 = lid margin
                for ui, un in enumerate(u_vals):
                    # Horizontal eye azimuth around eyeball center (-0.88 .. +0.88 rad)
                    ang_x = un * 0.92
                    arch = max(0.0, 1.0 - un * un)
                    # Slight natural upward outer-corner tilt
                    corner_tilt = 0.055 * (un * side)

                    if is_upper:
                        y_root = 0.86
                        y_open_margin = 0.44 * (arch ** 0.72) + corner_tilt - 0.08 * (1.0 - arch)
                        y_closed_margin = -0.18 * (arch ** 0.85) + corner_tilt - 0.08 * (1.0 - arch)
                    else:
                        y_root = -0.78
                        y_open_margin = -0.34 * (arch ** 0.78) + corner_tilt - 0.04 * (1.0 - arch)
                        y_closed_margin = -0.19 * (arch ** 0.85) + corner_tilt - 0.04 * (1.0 - arch)

                    ang_y_open = y_root + (y_open_margin - y_root) * vt
                    ang_y_closed = y_root + (y_closed_margin - y_root) * vt

                    # Slightly thicker outer lid roll near the margin
                    rad = r_outer + 0.0007 * (1.0 - vt) + (0.0003 if is_upper else 0.0001)
                    for target_list, ay in ((open_pos, ang_y_open), (closed_pos, ang_y_closed)):
                        cos_y = math.cos(ay)
                        sin_y = math.sin(ay)
                        cos_x = math.cos(ang_x)
                        sin_x = math.sin(ang_x)
                        px = cx + rad * cos_y * sin_x
                        py = cy + rad * sin_y
                        pz = cz + rad * cos_y * cos_x
                        target_list.append([px, py, pz])
                    uv_list.append([(un + 1.0) * 0.5, vt])

            for vi in range(v_segs):
                for ui in range(u_segs):
                    a = vi * cols + ui
                    b = a + 1
                    c = (vi + 1) * cols + ui
                    d = c + 1
                    if is_upper:
                        # vt goes downward (-Y), un rightward (+X)
                        tris.append((a, c, b))
                        tris.append((b, c, d))
                    else:
                        # vt goes upward (+Y), un rightward (+X)
                        tris.append((a, b, c))
                        tris.append((b, d, c))

            open_arr = np.array(open_pos, dtype=np.float32)
            closed_arr = np.array(closed_pos, dtype=np.float32)
            idx_arr = np.array(tris, dtype=np.uint32).reshape(-1)
            part = MeshPart(positions=open_arr, indices=idx_arr, uvs=np.array(uv_list, dtype=np.float32))
            part.finalize_normals()
            parts.append(part)
            blink_deltas.append((closed_arr - open_arr).astype(np.float32))

    combined = combine_parts(parts)
    blink_pos_delta = np.vstack(blink_deltas).astype(np.float32)
    return combined, blink_pos_delta


def _build_eyebrows() -> MeshPart:
    """Build natural soft arched eyebrows sitting right along the face_mesh supraorbital ridge."""
    parts: list[MeshPart] = []
    for side in (-1.0, 1.0):
        # u spans from inner brow (near midline) to outer tail
        ts = np.linspace(0.0, 1.0, 14)
        pts = []
        radii = []
        for t in ts:
            u = 0.5 + side * (0.068 + t * 0.165)
            # Soft natural Korean/editorial gentle arch peaking around t=0.64
            arch = math.sin(min(t / 0.72, 1.0) * math.pi * 0.5) if t < 0.72 else math.cos((t - 0.72) / 0.28 * math.pi * 0.42)
            v = 0.352 - 0.028 * arch + 0.012 * (t ** 2)
            fx, fy, fz = _eval_face_point(u, v)
            pts.append([fx, fy, fz + 0.0014])
            # Slightly fuller inner head, gently tapering tail
            r = 0.0033 * (1.0 - 0.58 * (t ** 1.45)) * (0.86 + 0.14 * math.sin(t * math.pi))
            radii.append(max(r, 0.0012))
        parts.append(make_tube(np.array(pts, dtype=np.float64), np.array(radii, dtype=np.float64), segs=10, scale_x=0.68, scale_z=1.18))
    return combine_parts(parts)


def _build_eyelashes() -> MeshPart:
    """Build natural curved upper lash band, delicate wispy lashes, and subtle lower outer lash rim."""
    parts: list[MeshPart] = []
    r_lid = EYE_BALL_RADIUS + 0.00190

    for side in (-1.0, 1.0):
        cx = side * EYE_X
        cy = EYE_Y
        cz = EYE_BALL_Z

        # Upper lash band following the exact open upper eyelid margin
        u_band = np.linspace(-0.88, 0.88, 16)
        pts = []
        radii = []
        for un in u_band:
            ang_x = un * 0.92
            arch = max(0.0, 1.0 - un * un)
            corner_tilt = 0.055 * (un * side)
            ay = 0.45 * (arch ** 0.72) + corner_tilt - 0.07 * (1.0 - arch)
            px = cx + r_lid * math.cos(ay) * math.sin(ang_x)
            py = cy + r_lid * math.sin(ay)
            pz = cz + r_lid * math.cos(ay) * math.cos(ang_x) + 0.0005
            pts.append([px, py, pz])
            # Thicker toward outer corner for subtle eyeliner/lash definition
            outer_boost = 0.75 + 0.45 * smoothstep(-0.2, 0.8, np.array([un * side]))[0]
            radii.append(0.00115 * outer_boost)
        parts.append(make_tube(np.array(pts, dtype=np.float64), np.array(radii, dtype=np.float64), segs=8))

        # Individual wispy curled upper eyelashes
        for t in np.linspace(-0.62, 0.84, 9):
            ang_x = t * 0.92
            arch = max(0.0, 1.0 - t * t)
            corner_tilt = 0.055 * (t * side)
            ay = 0.45 * (arch ** 0.72) + corner_tilt - 0.07 * (1.0 - arch)
            bx = cx + r_lid * math.cos(ay) * math.sin(ang_x)
            by = cy + r_lid * math.sin(ay)
            bz = cz + r_lid * math.cos(ay) * math.cos(ang_x) + 0.0006
            lash_len = 0.0028 + 0.0019 * float(smoothstep(-0.4, 0.85, np.array([t * side]))[0])
            lash_pts = np.array(
                [
                    [bx, by, bz],
                    [bx + side * 0.0012 * (0.4 + 0.6 * max(t * side, 0.0)), by + lash_len * 0.48, bz + lash_len * 0.72],
                    [bx + side * 0.0020 * (0.4 + 0.6 * max(t * side, 0.0)), by + lash_len * 1.02, bz + lash_len * 0.96],
                ],
                dtype=np.float64,
            )
            parts.append(make_tube(lash_pts, np.array([0.00065, 0.00042, 0.00018], dtype=np.float64), segs=6))

        # Delicate subtle lower lash rim (outer two-thirds)
        u_low = np.linspace(-0.35, 0.82, 10)
        low_pts = []
        low_radii = []
        for un_raw in u_low:
            un = un_raw * side
            ang_x = un * 0.92
            arch = max(0.0, 1.0 - un * un)
            corner_tilt = 0.055 * (un * side)
            ay = -0.34 * (arch ** 0.78) + corner_tilt - 0.04 * (1.0 - arch)
            px = cx + r_lid * math.cos(ay) * math.sin(ang_x)
            py = cy + r_lid * math.sin(ay)
            pz = cz + r_lid * math.cos(ay) * math.cos(ang_x) + 0.0003
            low_pts.append([px, py, pz])
            low_radii.append(0.00065)
        parts.append(make_tube(np.array(low_pts, dtype=np.float64), np.array(low_radii, dtype=np.float64), segs=6))

    return combine_parts(parts)


def _build_head_back_mesh() -> MeshPart:
    """Build cranium back/sides/crown/chin-under + anatomical ears with continuous [0,1] UV."""
    parts: list[MeshPart] = []

    # Main back/side cranium spanning seamlessly around behind face_mesh (phi in [1.22, 2*pi - 1.22])
    v_segs = 28
    u_segs = 44
    thetas = np.linspace(0.015, math.pi - 0.015, v_segs + 1)
    # Continuous wrap: right temple (+1.20) -> back (pi) -> left temple (2*pi - 1.20)
    phi_start = FACE_PHI_HALF - 0.08
    phi_end = 2.0 * math.pi - (FACE_PHI_HALF - 0.08)
    phis = np.linspace(phi_start, phi_end, u_segs + 1)

    pos_list: list[list[float]] = []
    uv_list: list[list[float]] = []
    tris: list[tuple[int, int, int]] = []
    cols = u_segs + 1

    for vi, theta in enumerate(thetas):
        v = vi / v_segs
        st = math.sin(theta)
        ct = math.cos(theta)
        for ui, phi in enumerate(phis):
            u = ui / u_segs
            # Slight occipital fullness at rear of skull & smooth nape taper
            occiput = 0.006 * math.exp(-0.5 * ((phi - math.pi) / 0.85) ** 2) * math.exp(-0.5 * ((v - 0.42) / 0.22) ** 2)
            x = (HEAD_RX * 0.996) * st * math.sin(phi)
            y = HEAD_CENTER_Y + (HEAD_RY * 0.996) * ct
            z = -0.003 + (HEAD_RZ * 0.996 + occiput) * st * math.cos(phi)
            pos_list.append([x, y, z])
            uv_list.append([u, v])

    for vi in range(v_segs):
        for ui in range(u_segs):
            a = vi * cols + ui
            b = a + 1
            c = (vi + 1) * cols + ui
            d = c + 1
            tris.append((a, c, b))
            tris.append((b, c, d))

    back_shell = MeshPart(
        positions=np.array(pos_list, dtype=np.float32),
        indices=np.array(tris, dtype=np.uint32).reshape(-1),
        uvs=np.array(uv_list, dtype=np.float32),
    )
    back_shell.finalize_normals()
    parts.append(back_shell)

    # Full rounded skull crown (above forehead hairline) with continuous polar UV
    skull_top = make_uv_sphere(
        (0.0, HEAD_CENTER_Y, -0.003),
        (HEAD_RX * 0.994, HEAD_RY * 0.994, HEAD_RZ * 0.994),
        u_segs=36,
        v_segs=12,
        theta_min=0.0,
        theta_max=FACE_THETA_MIN + 0.14,
    )
    parts.append(skull_top)

    # Smooth underside / submental jaw blend into neck
    skull_chin_under = make_uv_sphere(
        (0.0, HEAD_CENTER_Y - 0.008, -0.006),
        (HEAD_RX * 0.90, HEAD_RY * 0.88, HEAD_RZ * 0.88),
        u_segs=28,
        v_segs=10,
        theta_min=2.18,
        theta_max=math.pi,
    )
    parts.append(skull_chin_under)

    # Sculpted anatomical left & right ears
    for side in (-1.0, 1.0):
        parts.append(_make_ear(side))

    return combine_parts(parts)


@dataclass
class AvatarBaseBundle:
    body: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    face: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    head_back: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    eyes_sclera: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    eyes_iris: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    eyes_cornea: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    eyelids: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]], tuple[np.ndarray, np.ndarray]]
    eyebrows: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    eyelashes: tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]
    iris_png: bytes


def build_avatar_base() -> AvatarBaseBundle:
    """Build high-density anatomical digital human avatar bundle for avatar_base.glb."""
    body_parts: list[MeshPart] = []

    # 1. High-resolution sculpted torso & neck (clavicles, sternal notch, trapezius, hourglass curve)
    y_vals = np.linspace(0.76, 1.498, 44)
    prof = interp_profile(y_vals, TORSO_KEYFRAMES)
    torso_segs = 48
    t_ring = np.linspace(0.0, 2.0 * math.pi, torso_segs, endpoint=False)
    torso_rings: list[np.ndarray] = []
    for y, row in zip(y_vals, prof):
        ring = make_ellipse_ring(
            0.0,
            float(y),
            float(row[2]),
            float(row[0]),
            float(row[1]),
            segs=torso_segs,
            bust_bulge=float(row[3]),
            front_bulge=float(row[4]),
            back_indent=float(row[5]),
        ).astype(np.float64)

        cos_t = np.cos(t_ring)
        sin_t = np.sin(t_ring)
        abs_x = np.abs(ring[:, 0])

        # Collarbone (clavicle) gentle ridges at y ≈ 1.365
        clav_y = float(np.exp(-0.5 * ((y - 1.365) / 0.015) ** 2))
        if clav_y > 0.02:
            clav_x = np.exp(-0.5 * ((abs_x - 0.072) / 0.044) ** 2)
            ring[:, 2] += 0.0042 * clav_y * clav_x * np.maximum(cos_t, 0.0) ** 2
            # Subtle sternal notch hollow between clavicles
            notch_x = np.exp(-0.5 * (ring[:, 0] / 0.020) ** 2)
            ring[:, 2] -= 0.0038 * clav_y * notch_x * np.maximum(cos_t, 0.0) ** 3

        # Smooth trapezius slope connecting neck base (y=1.41) cleanly out to shoulders (y=1.35)
        trap_y = float(np.exp(-0.5 * ((y - 1.395) / 0.026) ** 2))
        if trap_y > 0.02:
            trap_lat = np.abs(sin_t) ** 1.8
            ring[:, 1] += 0.0045 * trap_y * trap_lat

        # Subtle sternum valley between bust lobes
        stern_y = float(np.exp(-0.5 * ((y - 1.24) / 0.055) ** 2))
        if stern_y > 0.02:
            stern_x = np.exp(-0.5 * (ring[:, 0] / 0.026) ** 2)
            ring[:, 2] -= 0.0055 * stern_y * stern_x * np.maximum(cos_t, 0.0) ** 3

        # Gentle gluteal fullness & spinal groove on posterior torso
        glute_y = float(np.exp(-0.5 * ((y - 0.86) / 0.055) ** 2))
        if glute_y > 0.02:
            lobe_back = np.exp(-0.5 * ((np.abs(ring[:, 0]) - 0.068) / 0.045) ** 2)
            ring[:, 2] -= 0.011 * glute_y * lobe_back * np.maximum(-cos_t, 0.0) ** 2
        spine_y = float(smoothstep(0.92, 1.04, np.array([y]))[0]) * float(1.0 - smoothstep(1.30, 1.38, np.array([y]))[0])
        if spine_y > 0.02:
            spine_x = np.exp(-0.5 * (ring[:, 0] / 0.022) ** 2)
            ring[:, 2] += 0.0042 * spine_y * spine_x * np.maximum(-cos_t, 0.0) ** 3

        torso_rings.append(ring.astype(np.float32))
    body_parts.append(make_loft(torso_rings, cap_bottom=True, cap_top=True))

    # 2. High-resolution sculpted legs (patella, calf gastrocnemius, achilles, ankle malleolus) & feet
    leg_ys = np.linspace(0.065, 0.840, 28)
    leg_prof = interp_profile(leg_ys, LEG_KEYFRAMES)
    leg_segs = 28
    t_leg = np.linspace(0.0, 2.0 * math.pi, leg_segs, endpoint=False)
    cos_l = np.cos(t_leg)
    sin_l = np.sin(t_leg)
    for side in (-1.0, 1.0):
        rings: list[np.ndarray] = []
        for y, row in zip(leg_ys, leg_prof):
            ring = make_ellipse_ring(
                side * float(row[0]),
                float(y),
                float(row[1]),
                float(row[2]),
                float(row[3]),
                segs=leg_segs,
            ).astype(np.float64)
            # Subtle knee patella highlight
            knee_w = float(np.exp(-0.5 * ((y - 0.458) / 0.032) ** 2))
            if knee_w > 0.02:
                ring[:, 2] += 0.0042 * knee_w * np.maximum(cos_l, 0.0) ** 3
            # Sculpted calf gastrocnemius curve (posterior bulge)
            calf_w = float(np.exp(-0.5 * ((y - 0.305) / 0.060) ** 2))
            if calf_w > 0.02:
                ring[:, 2] -= 0.0075 * calf_w * np.maximum(-cos_l, 0.0) ** 2
            # Subtle ankle malleolus contour
            ankle_w = float(np.exp(-0.5 * ((y - 0.088) / 0.018) ** 2))
            if ankle_w > 0.02:
                ring[:, 0] += side * 0.0030 * ankle_w * (np.abs(sin_l) ** 2) * np.sign(sin_l * side)
            rings.append(ring.astype(np.float32))
        body_parts.append(make_loft(rings, cap_bottom=True, cap_top=True))

        # Sculpted foot resting flat at y=0.0 (heel, medial arch lift, instep, rounded forefoot)
        foot_rings = [
            make_ellipse_ring(side * 0.078, 0.000, 0.036, 0.038, 0.098, segs=24, front_bulge=0.013),
            make_ellipse_ring(side * 0.078, 0.018, 0.035, 0.041, 0.100, segs=24, front_bulge=0.011),
            make_ellipse_ring(side * 0.078, 0.040, 0.024, 0.039, 0.088, segs=24, front_bulge=0.006),
            make_ellipse_ring(side * 0.078, 0.058, 0.009, 0.037, 0.062, segs=24),
            make_ellipse_ring(side * 0.078, 0.074, -0.005, 0.036, 0.042, segs=24),
        ]
        body_parts.append(make_loft(foot_rings, cap_bottom=True, cap_top=True))

    # 3. Arms + shoulder deltoid caps + sculpted hands with 5 fingers
    for side in (-1.0, 1.0):
        pts, radii = build_arm_polyline(side)
        # Arm sweeps smoothly from shoulder to wrist (pts[:7]); sculpted hand continues past wrist
        body_parts.append(make_tube(pts[:7], radii[:7], segs=22, cap_start=True, cap_end=True))
        body_parts.append(make_uv_sphere((side * 0.172, 1.345, -0.006), (0.052, 0.050, 0.049), u_segs=20, v_segs=14))
        body_parts.append(_make_sculpted_hand(side))

    body_ref = combine_parts(body_parts)
    body_base, body_targets = build_morphed_mesh(body_ref, is_head_attachment=False)

    # 4. Separate anatomical front face_mesh with normalized [0,1] UV (v=0 top, v≈0.42 eyes, v≈0.72 mouth, v=1 chin)
    u_segs = 52
    v_segs = 44
    u_vals = np.linspace(0.0, 1.0, u_segs + 1)
    v_vals = np.linspace(0.0, 1.0, v_segs + 1)

    face_pos: list[list[float]] = []
    face_uv: list[list[float]] = []
    face_tris: list[tuple[int, int, int]] = []

    for v in v_vals:
        for u in u_vals:
            fx, fy, fz = _eval_face_point(float(u), float(v))
            face_pos.append([fx, fy, fz])
            face_uv.append([float(u), float(v)])

    cols = u_segs + 1
    for vi in range(v_segs):
        for ui in range(u_segs):
            a = vi * cols + ui
            b = a + 1
            c = (vi + 1) * cols + ui
            d = c + 1
            face_tris.append((a, c, b))
            face_tris.append((b, c, d))

    face_ref = MeshPart(
        positions=np.array(face_pos, dtype=np.float32),
        indices=np.array(face_tris, dtype=np.uint32).reshape(-1),
        uvs=np.array(face_uv, dtype=np.float32),
    )
    face_ref.finalize_normals()
    face_base, face_targets = build_morphed_mesh(face_ref, is_head_attachment=True)

    # 5. Separate head_back_mesh (cranium sides/back/crown/underside + sculpted ears, continuous UV)
    head_back_ref = _build_head_back_mesh()
    head_back_base, head_back_targets = build_morphed_mesh(head_back_ref, is_head_attachment=True)

    # 6. Layered realistic eyes: sclera, dark-brown iris (with embedded PNG texture), glossy cornea
    sclera_parts = [
        make_uv_sphere((-EYE_X, EYE_Y, EYE_BALL_Z), (EYE_BALL_RADIUS, EYE_BALL_RADIUS * 0.985, EYE_BALL_RADIUS), u_segs=24, v_segs=16),
        make_uv_sphere((EYE_X, EYE_Y, EYE_BALL_Z), (EYE_BALL_RADIUS, EYE_BALL_RADIUS * 0.985, EYE_BALL_RADIUS), u_segs=24, v_segs=16),
    ]
    sclera_base, sclera_targets = build_morphed_mesh(combine_parts(sclera_parts), is_head_attachment=True)

    iris_parts = [
        _make_front_eye_cap((-EYE_X, EYE_Y, EYE_BALL_Z), EYE_BALL_RADIUS + 0.00028, theta_max=0.56, u_segs=24, v_segs=10, planar_uv=True),
        _make_front_eye_cap((EYE_X, EYE_Y, EYE_BALL_Z), EYE_BALL_RADIUS + 0.00028, theta_max=0.56, u_segs=24, v_segs=10, planar_uv=True),
    ]
    iris_base, iris_targets = build_morphed_mesh(combine_parts(iris_parts), is_head_attachment=True)

    cornea_parts = [
        _make_front_eye_cap((-EYE_X, EYE_Y, EYE_BALL_Z), EYE_BALL_RADIUS + 0.00088, theta_max=0.72, u_segs=24, v_segs=10, planar_uv=False),
        _make_front_eye_cap((EYE_X, EYE_Y, EYE_BALL_Z), EYE_BALL_RADIUS + 0.00088, theta_max=0.72, u_segs=24, v_segs=10, planar_uv=False),
    ]
    cornea_base, cornea_targets = build_morphed_mesh(combine_parts(cornea_parts), is_head_attachment=True)

    # 7. Eyelids with morph_blink target
    eyelids_ref, blink_pos_delta = _build_eyelids_with_blink()
    eyelids_base, eyelids_targets = build_morphed_mesh(eyelids_ref, is_head_attachment=True)
    blink_normals = compute_vertex_normals(eyelids_base.positions + blink_pos_delta, eyelids_base.indices)
    blink_norm_delta = (blink_normals - eyelids_base.finalize_normals()).astype(np.float32)

    # 8. Natural arched eyebrows & wispy eyelashes
    brows_base, brows_targets = build_morphed_mesh(_build_eyebrows(), is_head_attachment=True)
    lashes_base, lashes_targets = build_morphed_mesh(_build_eyelashes(), is_head_attachment=True)

    return AvatarBaseBundle(
        body=(body_base, body_targets),
        face=(face_base, face_targets),
        head_back=(head_back_base, head_back_targets),
        eyes_sclera=(sclera_base, sclera_targets),
        eyes_iris=(iris_base, iris_targets),
        eyes_cornea=(cornea_base, cornea_targets),
        eyelids=(eyelids_base, eyelids_targets, (blink_pos_delta, blink_norm_delta)),
        eyebrows=(brows_base, brows_targets),
        eyelashes=(lashes_base, lashes_targets),
        iris_png=generate_iris_png(256),
    )


# ---------------------------------------------------------------------------
# Catalog item procedural geometry generators
# ---------------------------------------------------------------------------

def build_hair_bob() -> MeshPart:
    """Classic chin-length bob haircut hugging the cranium with front side-swept bangs."""
    parts: list[MeshPart] = []
    # Main domed hair shell covering back/sides/top down to jaw (y=1.455)
    y_levels = np.linspace(1.455, 1.692, 18)
    segs = 38
    rings: list[np.ndarray] = []
    t = np.linspace(0.0, 2.0 * math.pi, segs, endpoint=False)
    for y in y_levels:
        ny = np.clip((y - HEAD_CENTER_Y) / 0.124, -1.0, 1.0)
        if y >= HEAD_CENTER_Y:
            scale = math.sqrt(max(1.0 - ny * ny, 0.03))
            rx = (HEAD_RX + 0.018) * scale
            rz = (HEAD_RZ + 0.018) * scale
        else:
            # Slight inward curl at bob hem
            t_low = (HEAD_CENTER_Y - y) / (HEAD_CENTER_Y - 1.455)
            curl = 1.0 + 0.08 * math.sin(t_low * math.pi) - 0.10 * (t_low ** 2)
            rx = (HEAD_RX + 0.020) * curl
            rz = (HEAD_RZ + 0.018) * curl
        x = rx * np.sin(t)
        # Keep face front open below forehead
        face_open = np.maximum(np.cos(t), 0.0)
        if y < 1.615:
            open_amt = float(np.clip((1.615 - y) / 0.06, 0.0, 1.0))
            # Gently pull front hair outward/back around face oval
            z = rz * np.cos(t) - 0.012 - 0.025 * open_amt * (face_open ** 1.6)
            # Widen sides slightly to frame cheeks
            x *= 1.0 + 0.07 * open_amt * (np.abs(np.sin(t)) ** 1.5)
        else:
            z = rz * np.cos(t) - 0.008
        rings.append(np.column_stack([x, np.full_like(t, y), z]).astype(np.float32))
    parts.append(make_loft(rings, cap_bottom=False, cap_top=True))

    # Full rounded crown volume
    parts.append(make_uv_sphere((0.0, HEAD_CENTER_Y + 0.012, -0.010), (HEAD_RX + 0.017, HEAD_RY + 0.018, HEAD_RZ + 0.017), u_segs=28, v_segs=14, theta_min=0.0, theta_max=1.35))

    # Soft side-framing bob locks left & right
    for side in (-1.0, 1.0):
        pts = np.array(
            [
                [side * 0.048, 1.650, 0.046],
                [side * 0.078, 1.600, 0.048],
                [side * 0.088, 1.535, 0.036],
                [side * 0.080, 1.468, 0.028],
            ],
            dtype=np.float64,
        )
        radii = np.array([0.022, 0.026, 0.028, 0.022], dtype=np.float64)
        parts.append(make_tube(pts, radii, segs=14, cap_start=True, cap_end=True, scale_x=0.72, scale_z=1.25))

    # Wispy forehead bangs arc
    bang_pts = np.array(
        [
            [-0.068, 1.615, 0.062],
            [-0.030, 1.628, 0.086],
            [0.015, 1.626, 0.088],
            [0.060, 1.612, 0.068],
        ],
        dtype=np.float64,
    )
    parts.append(make_tube(bang_pts, np.array([0.020, 0.024, 0.024, 0.019]), segs=12))

    return combine_parts(parts)


def build_hair_long() -> MeshPart:
    """Long wavy hair flowing down back and framing both sides over the shoulders."""
    parts: list[MeshPart] = []

    # Crown cap
    parts.append(
        make_uv_sphere(
            (0.0, HEAD_CENTER_Y + 0.010, -0.012),
            (HEAD_RX + 0.019, HEAD_RY + 0.019, HEAD_RZ + 0.019),
            u_segs=30,
            v_segs=14,
            theta_min=0.0,
            theta_max=1.50,
        )
    )

    # Flowing wavy back curtain (y from 1.59 down to 1.13)
    ys = np.linspace(1.13, 1.59, 22)
    u_angles = np.linspace(math.pi * 0.42, math.pi * 1.58, 22)
    rings: list[np.ndarray] = []
    for y in ys:
        t_down = (1.59 - y) / (1.59 - 1.13)
        wave_z = 0.014 * math.sin(t_down * math.pi * 3.0)
        wave_x = 0.012 * math.sin(t_down * math.pi * 2.5)
        rx = 0.098 + 0.068 * math.sin(min(t_down * 1.35, 1.0) * math.pi * 0.5) + wave_x
        rz = 0.105 + 0.032 * t_down
        cz = -0.028 - 0.070 * (t_down ** 0.85) + wave_z
        # Give thickness by building ribbon curved ring
        outer = np.column_stack([rx * np.sin(u_angles), np.full_like(u_angles, y), cz + rz * np.cos(u_angles)])
        inner = np.column_stack([(rx - 0.024) * np.sin(u_angles[::-1]), np.full_like(u_angles, y), cz + (rz - 0.024) * np.cos(u_angles[::-1])])
        rings.append(np.vstack([outer, inner]).astype(np.float32))
    parts.append(make_loft(rings, cap_bottom=True, cap_top=True, closed_u=True))

    # Long front-shoulder wavy tendrils
    for side in (-1.0, 1.0):
        pts = np.array(
            [
                [side * 0.056, 1.640, 0.045],
                [side * 0.088, 1.575, 0.040],
                [side * 0.096, 1.490, 0.028],
                [side * 0.112, 1.405, 0.056],
                [side * 0.118, 1.325, 0.082],
                [side * 0.106, 1.240, 0.098],
                [side * 0.112, 1.165, 0.094],
            ],
            dtype=np.float64,
        )
        radii = np.array([0.022, 0.027, 0.028, 0.028, 0.027, 0.024, 0.015], dtype=np.float64)
        parts.append(make_tube(pts, radii, segs=14, scale_x=0.80, scale_z=1.18))

    return combine_parts(parts)


def build_top_blazer() -> tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]:
    """Tailored blazer covering torso y=0.86..1.395 with lapels & long sleeves (5 MorphTargets)."""
    parts: list[MeshPart] = []

    y_vals = np.linspace(0.86, 1.395, 22)
    prof = interp_profile(y_vals, TORSO_KEYFRAMES)
    rings: list[np.ndarray] = []
    for y, row in zip(y_vals, prof):
        # Structured tailoring clearance over body (slightly boxier at waist & shoulders)
        shoulder_boost = 0.014 * float(smoothstep(1.26, 1.39, np.array([y]))[0])
        waist_ease = 0.018 * float(gaussian(np.array([y]), 1.06, 0.09)[0])
        hem_flare = 0.012 * float(smoothstep(0.96, 0.86, np.array([y]))[0])
        rx = float(row[0]) + 0.013 + shoulder_boost + waist_ease + hem_flare
        rz = float(row[1]) + 0.014 + waist_ease * 0.6 + hem_flare * 0.5
        rings.append(
            make_ellipse_ring(
                0.0,
                float(y),
                float(row[2]),
                rx,
                rz,
                segs=36,
                bust_bulge=float(row[3]) * 0.85,
                front_bulge=float(row[4]) + 0.004,
                back_indent=float(row[5]) * 0.4,
            )
        )
    parts.append(make_loft(rings, cap_bottom=True, cap_top=True))

    # Notched lapel collar panels on front chest
    for side in (-1.0, 1.0):
        pts = np.array(
            [
                [side * 0.010, 1.155, 0.122],
                [side * 0.036, 1.245, 0.132],
                [side * 0.056, 1.335, 0.104],
                [side * 0.054, 1.395, 0.044],
                [side * 0.020, 1.408, -0.048],
            ],
            dtype=np.float64,
        )
        radii = np.array([0.012, 0.017, 0.021, 0.018, 0.013], dtype=np.float64)
        parts.append(make_tube(pts, radii, segs=10, scale_x=1.45, scale_z=0.55))

    # Center front buttons
    for by in (1.03, 1.10):
        parts.append(make_uv_sphere((0.0, by, 0.108), (0.008, 0.008, 0.005), u_segs=10, v_segs=8))

    # Structured blazer sleeves with shoulder pad lift
    for side in (-1.0, 1.0):
        pts, radii = build_arm_polyline(side)
        sleeve_pts = pts[:7].copy()
        sleeve_radii = radii[:7] + 0.011
        sleeve_radii[0] += 0.008  # crisp shoulder pad
        parts.append(make_tube(sleeve_pts, sleeve_radii, segs=18, cap_start=True, cap_end=True))

    ref = combine_parts(parts)
    return build_morphed_mesh(ref, is_head_attachment=False)


def build_top_knit() -> tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]:
    """Cozy crewneck knit sweater y=0.95..1.405 with ribbed hem & collar (5 MorphTargets)."""
    parts: list[MeshPart] = []

    y_vals = np.linspace(0.95, 1.405, 22)
    prof = interp_profile(y_vals, TORSO_KEYFRAMES)
    rings: list[np.ndarray] = []
    for y, row in zip(y_vals, prof):
        ease = 0.019
        rx = float(row[0]) + ease
        rz = float(row[1]) + ease
        rings.append(
            make_ellipse_ring(
                0.0,
                float(y),
                float(row[2]),
                rx,
                rz,
                segs=36,
                bust_bulge=float(row[3]) * 0.90,
                front_bulge=float(row[4]),
                back_indent=float(row[5]) * 0.6,
            )
        )
    parts.append(make_loft(rings, cap_bottom=True, cap_top=True))

    # Ribbed crewneck collar torus
    parts.append(make_torus_arc((0.0, 1.408, -0.003), 0.068, 0.062, 0.014, major_segs=32, minor_segs=10, dip_front=0.012))

    # Ribbed bottom hem band
    hem_row = interp_profile(np.array([0.96]), TORSO_KEYFRAMES)[0]
    parts.append(make_torus_arc((0.0, 0.956, float(hem_row[2])), float(hem_row[0]) + 0.018, float(hem_row[1]) + 0.017, 0.011, major_segs=36, minor_segs=8))

    # Relaxed knit sleeves + cuffs
    for side in (-1.0, 1.0):
        pts, radii = build_arm_polyline(side)
        sleeve_pts = pts[:7].copy()
        sleeve_radii = radii[:7] + 0.010
        parts.append(make_tube(sleeve_pts, sleeve_radii, segs=18, cap_start=True, cap_end=True))

    ref = combine_parts(parts)
    return build_morphed_mesh(ref, is_head_attachment=False)


def build_bottom_slacks() -> tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]:
    """High-waisted wide-leg tailored slacks y=0.075..1.075 (5 MorphTargets)."""
    parts: list[MeshPart] = []

    # Upper pelvis/waist block
    y_vals = np.linspace(0.79, 1.075, 14)
    prof = interp_profile(y_vals, TORSO_KEYFRAMES)
    pelvis_rings = [
        make_ellipse_ring(
            0.0,
            float(y),
            float(row[2]),
            float(row[0]) + 0.010,
            float(row[1]) + 0.011,
            segs=36,
            front_bulge=float(row[4]),
            back_indent=float(row[5]) * 0.5,
        )
        for y, row in zip(y_vals, prof)
    ]
    parts.append(make_loft(pelvis_rings, cap_bottom=True, cap_top=True))

    # Crisp waistband ring
    wb_row = interp_profile(np.array([1.065]), TORSO_KEYFRAMES)[0]
    parts.append(make_torus_arc((0.0, 1.068, float(wb_row[2])), float(wb_row[0]) + 0.011, float(wb_row[1]) + 0.011, 0.009, major_segs=36, minor_segs=8))

    # Wide-leg trouser legs draping smoothly straight down
    leg_ys = np.linspace(0.072, 0.855, 20)
    for side in (-1.0, 1.0):
        rings: list[np.ndarray] = []
        for y in leg_ys:
            t_top = float(smoothstep(0.072, 0.855, np.array([y]))[0])
            cx = side * (0.088 - 0.006 * t_top)
            cz = -0.008 + 0.003 * t_top
            rx = 0.084 + 0.010 * t_top
            rz = 0.088 + 0.012 * t_top
            rings.append(make_ellipse_ring(cx, float(y), cz, rx, rz, segs=24))
        parts.append(make_loft(rings, cap_bottom=True, cap_top=True))

    ref = combine_parts(parts)
    return build_morphed_mesh(ref, is_head_attachment=False)


def build_bottom_skirt() -> tuple[MeshPart, dict[str, tuple[np.ndarray, np.ndarray]]]:
    """Midi pleated A-line skirt y=0.38..1.075 (5 MorphTargets)."""
    parts: list[MeshPart] = []

    y_vals = np.linspace(0.38, 1.075, 26)
    prof = interp_profile(y_vals, TORSO_KEYFRAMES)
    rings: list[np.ndarray] = []
    for y in y_vals:
        if y >= 0.88:
            row = interp_profile(np.array([y]), TORSO_KEYFRAMES)[0]
            rx = float(row[0]) + 0.011
            rz = float(row[1]) + 0.012
            cz = float(row[2])
            pleat_t = float(smoothstep(1.03, 0.88, np.array([y]))[0])
        else:
            t_flare = (0.88 - y) / (0.88 - 0.38)
            rx = 0.175 + 0.118 * (t_flare ** 0.92)
            rz = 0.122 + 0.110 * (t_flare ** 0.92)
            cz = -0.010 + 0.006 * t_flare
            pleat_t = 1.0
        rings.append(
            make_ellipse_ring(
                0.0,
                float(y),
                cz,
                rx,
                rz,
                segs=80,
                pleat_amp=0.055 * pleat_t,
                pleat_count=20,
            )
        )
    parts.append(make_loft(rings, cap_bottom=True, cap_top=True))

    # Smooth waistband ring
    wb_row = interp_profile(np.array([1.065]), TORSO_KEYFRAMES)[0]
    parts.append(make_torus_arc((0.0, 1.068, float(wb_row[2])), float(wb_row[0]) + 0.012, float(wb_row[1]) + 0.012, 0.009, major_segs=36, minor_segs=8))

    ref = combine_parts(parts)
    return build_morphed_mesh(ref, is_head_attachment=False)


def build_shoes_loafer() -> MeshPart:
    """Pair of classic penny loafers resting flat on y=0.0."""
    parts: list[MeshPart] = []
    for side in (-1.0, 1.0):
        cx = side * 0.078
        rings = [
            make_ellipse_ring(cx, 0.000, 0.038, 0.043, 0.110, segs=24, front_bulge=0.016),
            make_ellipse_ring(cx, 0.018, 0.038, 0.044, 0.112, segs=24, front_bulge=0.016),
            make_ellipse_ring(cx, 0.048, 0.026, 0.044, 0.095, segs=24, front_bulge=0.010),
            make_ellipse_ring(cx, 0.074, 0.000, 0.041, 0.052, segs=24),
        ]
        parts.append(make_loft(rings, cap_bottom=True, cap_top=True))
        # Subtle low heel block
        parts.append(make_box((cx, 0.011, -0.048), (0.068, 0.022, 0.052)))
        # Penny strap saddle across vamp
        parts.append(make_box((cx, 0.064, 0.036), (0.078, 0.012, 0.024)))
    return combine_parts(parts)


def build_shoes_sneaker() -> MeshPart:
    """Pair of minimalist court sneakers with thick flat cup sole."""
    parts: list[MeshPart] = []
    for side in (-1.0, 1.0):
        cx = side * 0.078
        # Chunky flat sole
        sole_rings = [
            make_ellipse_ring(cx, 0.000, 0.040, 0.048, 0.118, segs=26, front_bulge=0.012),
            make_ellipse_ring(cx, 0.028, 0.040, 0.049, 0.118, segs=26, front_bulge=0.012),
        ]
        parts.append(make_loft(sole_rings, cap_bottom=True, cap_top=True))
        # Upper body
        upper_rings = [
            make_ellipse_ring(cx, 0.026, 0.038, 0.046, 0.112, segs=26, front_bulge=0.012),
            make_ellipse_ring(cx, 0.056, 0.024, 0.045, 0.094, segs=26, front_bulge=0.008),
            make_ellipse_ring(cx, 0.088, -0.002, 0.043, 0.056, segs=26),
        ]
        parts.append(make_loft(upper_rings, cap_bottom=True, cap_top=True))
        # Padded ankle collar rim
        parts.append(make_torus_arc((cx, 0.086, -0.004), 0.041, 0.050, 0.009, major_segs=24, minor_segs=8))
    return combine_parts(parts)


def build_acc_stud() -> MeshPart:
    """Pair of gold stud earrings at left & right earlobes."""
    parts: list[MeshPart] = []
    for side in (-1.0, 1.0):
        cx = side * (EAR_X + 0.010)
        parts.append(make_uv_sphere((cx, EAR_Y - 0.007, EAR_Z + 0.002), (0.006, 0.0075, 0.0075), u_segs=16, v_segs=12))
        parts.append(make_torus_arc((cx - side * 0.003, EAR_Y - 0.007, EAR_Z + 0.002), 0.001, 0.0072, 0.0018, major_segs=14, minor_segs=6))
    return combine_parts(parts)


def build_acc_necklace() -> MeshPart:
    """Slim chain necklace draping around collarbone with teardrop pendant."""
    parts: list[MeshPart] = []
    # Chain draped gently around neck/collarbone
    pts = []
    phis = np.linspace(0.0, 2.0 * math.pi, 36, endpoint=False)
    for p in phis:
        x = 0.068 * math.sin(p)
        z = 0.064 * math.cos(p) + 0.004
        # Dip gracefully down to upper sternum at front (+Z)
        front_dip = 0.072 * (max(math.cos(p), 0.0) ** 2.2)
        y = 1.425 - front_dip
        if math.cos(p) > 0.3:
            z += 0.024 * ((math.cos(p) - 0.3) / 0.7) ** 1.3
        pts.append([x, y, z])
    pts_arr = np.array(pts, dtype=np.float64)
    pts_arr = np.vstack([pts_arr, pts_arr[0:1]])
    parts.append(make_tube(pts_arr, np.full(len(pts_arr), 0.0024), segs=8, cap_start=False, cap_end=False))

    # Pendant bail + faceted oval charm resting at front chest
    parts.append(make_uv_sphere((0.0, 1.345, 0.094), (0.003, 0.006, 0.003), u_segs=10, v_segs=8))
    parts.append(make_uv_sphere((0.0, 1.329, 0.098), (0.009, 0.013, 0.005), u_segs=16, v_segs=12))
    return combine_parts(parts)


def build_acc_glasses() -> MeshPart:
    """Round thin metal eyewear frames with nose bridge & temple arms."""
    parts: list[MeshPart] = []
    frame_z = EYE_Z + 0.019
    lens_r = 0.021
    for side in (-1.0, 1.0):
        # Round front rim facing +Z (build tube in XY plane)
        angles = np.linspace(0.0, 2.0 * math.pi, 28, endpoint=False)
        rim_pts = np.column_stack(
            [
                side * EYE_X + lens_r * np.cos(angles),
                EYE_Y + lens_r * np.sin(angles),
                np.full_like(angles, frame_z),
            ]
        )
        rim_pts = np.vstack([rim_pts, rim_pts[0:1]])
        parts.append(make_tube(rim_pts, np.full(len(rim_pts), 0.0022), segs=8, cap_start=False, cap_end=False))

        # Temple arm extending back to ear top
        arm_pts = np.array(
            [
                [side * (EYE_X + lens_r), EYE_Y + 0.004, frame_z],
                [side * (EAR_X + 0.004), EYE_Y + 0.003, 0.045],
                [side * (EAR_X + 0.006), EAR_Y + 0.016, EAR_Z - 0.002],
                [side * (EAR_X + 0.004), EAR_Y - 0.002, EAR_Z - 0.022],
            ],
            dtype=np.float64,
        )
        parts.append(make_tube(arm_pts, np.full(len(arm_pts), 0.0020), segs=8, cap_start=True, cap_end=True))

    # Nose bridge
    bridge_pts = np.array(
        [
            [-(EYE_X - lens_r), EYE_Y + 0.003, frame_z],
            [0.0, EYE_Y + 0.007, frame_z + 0.004],
            [EYE_X - lens_r, EYE_Y + 0.003, frame_z],
        ],
        dtype=np.float64,
    )
    parts.append(make_tube(bridge_pts, np.full(len(bridge_pts), 0.0020), segs=8, cap_start=True, cap_end=True))
    return combine_parts(parts)


# ---------------------------------------------------------------------------
# Pure Python glTF 2.0 Binary (.glb) Writer
# ---------------------------------------------------------------------------

COMPONENT_FLOAT = 5126
COMPONENT_UINT = 5125
ARRAY_BUFFER = 34962
ELEMENT_ARRAY_BUFFER = 34963


@dataclass
class NodeSpec:
    name: str
    part: MeshPart
    base_color_hex: str
    roughness: float
    metalness: float
    morph_targets: dict[str, tuple[np.ndarray, np.ndarray]] | None = None
    extra_morph_targets: dict[str, tuple[np.ndarray, np.ndarray, float]] | None = None
    double_sided: bool = False
    base_color_alpha: float = 1.0
    alpha_mode: str | None = None
    embedded_png_bytes: bytes | None = None
    extras: dict[str, Any] = field(default_factory=dict)


def write_glb(output_path: Path, nodes: list[NodeSpec], generator_label: str = "total-coordination-dummy-asset-gen") -> None:
    """Serialize one or more MeshPart nodes into a strict glTF 2.0 binary (.glb) file."""
    bin_chunks = bytearray()
    buffer_views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []
    materials: list[dict[str, Any]] = []
    images: list[dict[str, Any]] = []
    samplers: list[dict[str, Any]] = []
    textures: list[dict[str, Any]] = []
    meshes: list[dict[str, Any]] = []
    gltf_nodes: list[dict[str, Any]] = []

    def append_bytes(data: bytes, target: int | None = None) -> int:
        # 4-byte align buffer offset
        pad = (-len(bin_chunks)) % 4
        if pad:
            bin_chunks.extend(b"\x00" * pad)
        offset = len(bin_chunks)
        bin_chunks.extend(data)
        bv: dict[str, Any] = {
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": len(data),
        }
        if target is not None:
            bv["target"] = target
        idx = len(buffer_views)
        buffer_views.append(bv)
        return idx

    def add_accessor(arr: np.ndarray, acc_type: str, component_type: int, target: int | None, include_minmax: bool) -> int:
        raw = np.ascontiguousarray(arr).tobytes()
        bv_idx = append_bytes(raw, target=target)
        acc: dict[str, Any] = {
            "bufferView": bv_idx,
            "byteOffset": 0,
            "componentType": component_type,
            "count": int(arr.shape[0]),
            "type": acc_type,
        }
        if include_minmax:
            if arr.ndim == 1:
                acc["min"] = [float(np.min(arr))]
                acc["max"] = [float(np.max(arr))]
            else:
                acc["min"] = [float(v) for v in np.min(arr, axis=0)]
                acc["max"] = [float(v) for v in np.max(arr, axis=0)]
        idx = len(accessors)
        accessors.append(acc)
        return idx

    for node_idx, spec in enumerate(nodes):
        part = spec.part
        normals = part.finalize_normals()
        positions = np.ascontiguousarray(part.positions, dtype=np.float32)
        indices = np.ascontiguousarray(part.indices, dtype=np.uint32)

        assert np.all(np.isfinite(positions)), f"{spec.name}: non-finite positions"
        assert np.all(np.isfinite(normals)), f"{spec.name}: non-finite normals"
        assert int(np.max(indices)) < positions.shape[0], f"{spec.name}: index out of bounds"

        pos_acc = add_accessor(positions, "VEC3", COMPONENT_FLOAT, ARRAY_BUFFER, include_minmax=True)
        norm_acc = add_accessor(normals, "VEC3", COMPONENT_FLOAT, ARRAY_BUFFER, include_minmax=True)
        idx_acc = add_accessor(indices, "SCALAR", COMPONENT_UINT, ELEMENT_ARRAY_BUFFER, include_minmax=True)

        attributes: dict[str, int] = {
            "POSITION": pos_acc,
            "NORMAL": norm_acc,
        }
        if part.uvs is not None:
            uvs = np.ascontiguousarray(part.uvs, dtype=np.float32)
            assert np.all(np.isfinite(uvs)), f"{spec.name}: non-finite uvs"
            attributes["TEXCOORD_0"] = add_accessor(uvs, "VEC2", COMPONENT_FLOAT, ARRAY_BUFFER, include_minmax=True)

        mat_idx = len(materials)
        pbr_def: dict[str, Any] = {
            "baseColorFactor": hex_to_linear_rgba(spec.base_color_hex, float(spec.base_color_alpha)),
            "metallicFactor": float(spec.metalness),
            "roughnessFactor": float(spec.roughness),
        }
        if spec.embedded_png_bytes is not None:
            img_bv_idx = append_bytes(spec.embedded_png_bytes, target=None)
            img_idx = len(images)
            images.append(
                {
                    "bufferView": img_bv_idx,
                    "mimeType": "image/png",
                    "name": f"{spec.name}_tex",
                }
            )
            if not samplers:
                samplers.append(
                    {
                        "magFilter": 9729,  # LINEAR
                        "minFilter": 9987,  # LINEAR_MIPMAP_LINEAR
                        "wrapS": 33071,     # CLAMP_TO_EDGE
                        "wrapT": 33071,     # CLAMP_TO_EDGE
                    }
                )
            tex_idx = len(textures)
            textures.append({"sampler": 0, "source": img_idx})
            pbr_def["baseColorTexture"] = {"index": tex_idx}
            # When using an embedded baseColorTexture, keep factor white unless caller tinted it.
            if spec.base_color_hex.upper() == IRIS_COLOR_HEX.upper():
                pbr_def["baseColorFactor"] = [1.0, 1.0, 1.0, float(spec.base_color_alpha)]

        mat_def: dict[str, Any] = {
            "name": f"{spec.name}_mat",
            "pbrMetallicRoughness": pbr_def,
            "doubleSided": spec.double_sided,
        }
        if spec.alpha_mode is not None:
            mat_def["alphaMode"] = spec.alpha_mode
        materials.append(mat_def)

        primitive: dict[str, Any] = {
            "attributes": attributes,
            "indices": idx_acc,
            "material": mat_idx,
            "mode": 4,  # TRIANGLES
        }

        mesh_def: dict[str, Any] = {
            "name": spec.name,
            "primitives": [primitive],
        }

        if spec.morph_targets is not None:
            target_names: list[str] = []
            targets_list: list[dict[str, int]] = []
            target_weights: list[float] = []
            for key in MORPH_TARGET_KEYS:
                if key not in spec.morph_targets:
                    raise KeyError(f"{spec.name}: missing morph target key {key}")
                dp, dn = spec.morph_targets[key]
                dp32 = np.ascontiguousarray(dp, dtype=np.float32)
                dn32 = np.ascontiguousarray(dn, dtype=np.float32)
                assert dp32.shape == positions.shape, f"{spec.name}.{key}: position delta shape mismatch"
                assert dn32.shape == normals.shape, f"{spec.name}.{key}: normal delta shape mismatch"
                assert np.all(np.isfinite(dp32)) and np.all(np.isfinite(dn32)), f"{spec.name}.{key}: non-finite delta"
                t_pos_acc = add_accessor(dp32, "VEC3", COMPONENT_FLOAT, ARRAY_BUFFER, include_minmax=True)
                t_norm_acc = add_accessor(dn32, "VEC3", COMPONENT_FLOAT, ARRAY_BUFFER, include_minmax=True)
                targets_list.append({"POSITION": t_pos_acc, "NORMAL": t_norm_acc})
                target_names.append(key)
                target_weights.append(0.5)

            if spec.extra_morph_targets:
                for extra_key, (dp, dn, init_w) in spec.extra_morph_targets.items():
                    dp32 = np.ascontiguousarray(dp, dtype=np.float32)
                    dn32 = np.ascontiguousarray(dn, dtype=np.float32)
                    assert dp32.shape == positions.shape, f"{spec.name}.{extra_key}: position delta shape mismatch"
                    assert dn32.shape == normals.shape, f"{spec.name}.{extra_key}: normal delta shape mismatch"
                    assert np.all(np.isfinite(dp32)) and np.all(np.isfinite(dn32)), f"{spec.name}.{extra_key}: non-finite delta"
                    t_pos_acc = add_accessor(dp32, "VEC3", COMPONENT_FLOAT, ARRAY_BUFFER, include_minmax=True)
                    t_norm_acc = add_accessor(dn32, "VEC3", COMPONENT_FLOAT, ARRAY_BUFFER, include_minmax=True)
                    targets_list.append({"POSITION": t_pos_acc, "NORMAL": t_norm_acc})
                    target_names.append(extra_key)
                    target_weights.append(float(init_w))

            primitive["targets"] = targets_list
            mesh_def["weights"] = target_weights
            mesh_def["extras"] = {"targetNames": target_names}

        if spec.extras:
            mesh_def.setdefault("extras", {}).update(spec.extras)

        meshes.append(mesh_def)
        gltf_nodes.append({"name": spec.name, "mesh": node_idx})

    # Pad BIN buffer to 4 bytes
    bin_pad = (-len(bin_chunks)) % 4
    if bin_pad:
        bin_chunks.extend(b"\x00" * bin_pad)

    gltf_doc: dict[str, Any] = {
        "asset": {
            "version": "2.0",
            "generator": generator_label,
        },
        "scene": 0,
        "scenes": [
            {
                "name": "Scene",
                "nodes": list(range(len(gltf_nodes))),
            }
        ],
        "nodes": gltf_nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_chunks)}],
    }
    if images:
        gltf_doc["images"] = images
    if samplers:
        gltf_doc["samplers"] = samplers
    if textures:
        gltf_doc["textures"] = textures

    json_bytes = json.dumps(gltf_doc, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    json_pad = (-len(json_bytes)) % 4
    if json_pad:
        json_bytes += b" " * json_pad

    total_length = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
    header = struct.pack("<4sII", b"glTF", 2, total_length)
    json_chunk_header = struct.pack("<II", len(json_bytes), 0x4E4F534A)  # 'JSON'
    bin_chunk_header = struct.pack("<II", len(bin_chunks), 0x004E4942)  # 'BIN\0'

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("wb") as f:
        f.write(header)
        f.write(json_chunk_header)
        f.write(json_bytes)
        f.write(bin_chunk_header)
        f.write(bin_chunks)


# ---------------------------------------------------------------------------
# SVG thumbnail generator (11 crisp fashion vector silhouettes)
# ---------------------------------------------------------------------------

def _svg_wrap(item_id: str, title: str, accent: str, body_svg: str) -> str:
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" role="img" aria-label="{title}">
  <defs>
    <radialGradient id="bg_{item_id}" cx="50%" cy="38%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#E9EEF5"/>
    </radialGradient>
    <filter id="sh_{item_id}" x="-15%" y="-15%" width="130%" height="135%">
      <feDropShadow dx="0" dy="8" stdDeviation="8" flood-color="#0F172A" flood-opacity="0.16"/>
    </filter>
  </defs>
  <rect width="256" height="256" rx="32" fill="url(#bg_{item_id})"/>
  <rect x="8" y="8" width="240" height="240" rx="26" fill="none" stroke="#CBD5E1" stroke-opacity="0.55" stroke-width="1.5"/>
  <circle cx="128" cy="128" r="88" fill="{accent}" fill-opacity="0.06"/>
  <g filter="url(#sh_{item_id})">
    {body_svg}
  </g>
</svg>
"""


def build_thumbnail_svg(item: dict[str, Any]) -> str:
    item_id = item["id"]
    name = item["name"]
    c = item["color"]

    shapes: dict[str, str] = {
        "hair_bob_01": (
            f'<circle cx="128" cy="134" r="38" fill="#F2D7C4" stroke="#E2BFA7" stroke-width="2"/>'
            f'<path d="M68 136 C68 78 95 54 128 54 C161 54 188 78 188 136 L192 178 C192 186 176 190 164 184 L166 130 C162 114 146 106 128 106 C110 106 94 114 90 130 L92 184 C80 190 64 186 64 178 Z" fill="{c}"/>'
            f'<path d="M88 102 C104 82 148 80 172 104" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="6" stroke-linecap="round"/>'
        ),
        "hair_long_01": (
            f'<path d="M80 112 C76 66 100 46 128 46 C156 46 180 66 176 112 C186 146 196 176 182 214 L154 214 C162 186 158 158 154 134 L102 134 C98 158 94 186 102 214 L74 214 C60 176 70 146 80 112 Z" fill="{c}"/>'
            f'<circle cx="128" cy="116" r="33" fill="#F2D7C4" stroke="#E2BFA7" stroke-width="2"/>'
            f'<path d="M90 106 C92 78 108 66 128 66 C148 66 164 78 166 106 C152 94 138 92 128 94 C118 92 104 94 90 106 Z" fill="{c}"/>'
            f'<path d="M84 152 Q74 174 86 196 M172 152 Q182 174 170 196" fill="none" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="4" stroke-linecap="round"/>'
        ),
        "top_blazer_01": (
            f'<path d="M86 58 L108 50 L128 96 L148 50 L170 58 L206 86 L192 188 L166 184 L168 112 L162 198 L94 198 L88 112 L90 184 L64 188 L50 86 Z" fill="{c}"/>'
            f'<path d="M108 50 L128 96 L108 116 L94 74 Z M148 50 L128 96 L148 116 L162 74 Z" fill="#334155"/>'
            f'<path d="M108 50 L128 96 L148 50 Z" fill="#E2E8F0"/>'
            f'<circle cx="128" cy="138" r="4" fill="#94A3B8"/><circle cx="128" cy="158" r="4" fill="#94A3B8"/>'
        ),
        "top_knit_01": (
            f'<path d="M92 60 Q128 78 164 60 L204 90 L192 188 L166 184 L164 114 L164 196 L92 196 L92 114 L90 184 L64 188 L52 90 Z" fill="{c}" stroke="#B8A994" stroke-width="2"/>'
            f'<path d="M96 62 Q128 84 160 62" fill="none" stroke="#A69680" stroke-width="8" stroke-linecap="round"/>'
            f'<rect x="92" y="182" width="72" height="14" rx="4" fill="#C4B39B"/>'
            f'<path d="M106 96 L106 174 M128 92 L128 174 M150 96 L150 174" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="3" stroke-linecap="round"/>'
        ),
        "bottom_slacks_01": (
            f'<path d="M84 48 L172 48 L186 208 L136 208 L128 106 L120 208 L70 208 Z" fill="{c}"/>'
            f'<rect x="84" y="48" width="88" height="16" rx="3" fill="#4B5563"/>'
            f'<path d="M106 72 L96 198 M150 72 L160 198" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="2.5" stroke-linecap="round"/>'
        ),
        "bottom_skirt_01": (
            f'<path d="M90 54 L166 54 L204 202 Q128 214 52 202 Z" fill="{c}"/>'
            f'<rect x="90" y="54" width="76" height="16" rx="3" fill="#443934"/>'
            f'<path d="M106 72 L86 204 M120 72 L112 206 M136 72 L144 206 M150 72 L170 204" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="3" stroke-linecap="round"/>'
        ),
        "shoes_loafer_01": (
            f'<path d="M46 164 L46 176 L208 176 C214 176 218 164 210 156 L160 132 L124 106 L94 114 L74 134 C56 140 46 150 46 164 Z" fill="{c}"/>'
            f'<rect x="46" y="166" width="52" height="14" rx="2" fill="#030712"/>'
            f'<rect x="112" y="122" width="44" height="12" rx="6" transform="rotate(24 134 128)" fill="#374151"/>'
            f'<path d="M160 144 C178 150 196 156 204 162" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="3" stroke-linecap="round"/>'
        ),
        "shoes_sneaker_01": (
            f'<path d="M42 156 L42 174 L214 174 C216 162 212 152 200 148 L156 132 L122 100 L92 108 L68 128 C52 134 42 144 42 156 Z" fill="{c}" stroke="#CBD5E1" stroke-width="2"/>'
            f'<rect x="40" y="162" width="176" height="18" rx="7" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2"/>'
            f'<path d="M126 112 L138 122 M136 120 L148 130 M146 128 L158 136" stroke="#94A3B8" stroke-width="3.5" stroke-linecap="round"/>'
        ),
        "acc_stud_01": (
            f'<circle cx="96" cy="128" r="28" fill="{c}" stroke="#B38F22" stroke-width="3"/>'
            f'<circle cx="96" cy="128" r="18" fill="none" stroke="#FFF4C2" stroke-opacity="0.7" stroke-width="3"/>'
            f'<circle cx="88" cy="118" r="6" fill="#FFFFFF" fill-opacity="0.65"/>'
            f'<circle cx="164" cy="128" r="28" fill="{c}" stroke="#B38F22" stroke-width="3"/>'
            f'<circle cx="164" cy="128" r="18" fill="none" stroke="#FFF4C2" stroke-opacity="0.7" stroke-width="3"/>'
            f'<circle cx="156" cy="118" r="6" fill="#FFFFFF" fill-opacity="0.65"/>'
        ),
        "acc_necklace_01": (
            f'<path d="M68 74 C68 122 94 166 128 166 C162 166 188 122 188 74" fill="none" stroke="{c}" stroke-width="5" stroke-linecap="round"/>'
            f'<circle cx="128" cy="166" r="5" fill="{c}"/>'
            f'<ellipse cx="128" cy="190" rx="14" ry="20" fill="{c}" stroke="#B38F22" stroke-width="2.5"/>'
            f'<ellipse cx="124" cy="183" rx="4" ry="7" fill="#FFFFFF" fill-opacity="0.55"/>'
        ),
        "acc_glasses_01": (
            f'<circle cx="88" cy="128" r="34" fill="#E0F2FE" fill-opacity="0.35" stroke="{c}" stroke-width="6"/>'
            f'<circle cx="168" cy="128" r="34" fill="#E0F2FE" fill-opacity="0.35" stroke="{c}" stroke-width="6"/>'
            f'<path d="M122 124 Q128 114 134 124" fill="none" stroke="{c}" stroke-width="6" stroke-linecap="round"/>'
            f'<path d="M54 122 L38 114 M202 122 L218 114" fill="none" stroke="{c}" stroke-width="5" stroke-linecap="round"/>'
            f'<path d="M74 114 A18 18 0 0 1 92 108 M154 114 A18 18 0 0 1 172 108" fill="none" stroke="#FFFFFF" stroke-opacity="0.7" stroke-width="4" stroke-linecap="round"/>'
        ),
    }

    if item_id not in shapes:
        raise KeyError(f"Missing SVG template for {item_id}")

    return _svg_wrap(item_id, name, c, shapes[item_id])


# ---------------------------------------------------------------------------
# Generation orchestrator
# ---------------------------------------------------------------------------

def generate_all(assets_dir: Path) -> None:
    thumbs_dir = assets_dir / "thumbnails"
    assets_dir.mkdir(parents=True, exist_ok=True)
    thumbs_dir.mkdir(parents=True, exist_ok=True)

    # 1. Base avatar (high-density anatomical digital human, 9 named meshes)
    bundle = build_avatar_base()
    body_base, body_targets = bundle.body
    face_base, face_targets = bundle.face
    head_back_base, head_back_targets = bundle.head_back
    sclera_base, sclera_targets = bundle.eyes_sclera
    iris_base, iris_targets = bundle.eyes_iris
    cornea_base, cornea_targets = bundle.eyes_cornea
    eyelids_base, eyelids_targets, (blink_dp, blink_dn) = bundle.eyelids
    brows_base, brows_targets = bundle.eyebrows
    lashes_base, lashes_targets = bundle.eyelashes

    avatar_nodes = [
        NodeSpec(
            name="body_mesh",
            part=body_base,
            base_color_hex=SKIN_COLOR_HEX,
            roughness=0.60,
            metalness=0.0,
            morph_targets=body_targets,
            double_sided=False,
        ),
        NodeSpec(
            name="face_mesh",
            part=face_base,
            base_color_hex=SKIN_COLOR_HEX,
            roughness=0.56,
            metalness=0.0,
            morph_targets=face_targets,
            double_sided=False,
            extras={"uvConvention": "gltf-top-left-origin", "makeupTarget": True, "eyeV": 0.42, "mouthV": 0.72},
        ),
        NodeSpec(
            name="head_back_mesh",
            part=head_back_base,
            base_color_hex=SKIN_COLOR_HEX,
            roughness=0.60,
            metalness=0.0,
            morph_targets=head_back_targets,
            double_sided=False,
            extras={"uvConvention": "continuous-wrap-side-back", "headBackTarget": True},
        ),
        NodeSpec(
            name="eyes_sclera_mesh",
            part=sclera_base,
            base_color_hex=SCLERA_COLOR_HEX,
            roughness=0.22,
            metalness=0.0,
            morph_targets=sclera_targets,
            double_sided=False,
        ),
        NodeSpec(
            name="eyes_iris_mesh",
            part=iris_base,
            base_color_hex=IRIS_COLOR_HEX,
            roughness=0.16,
            metalness=0.02,
            morph_targets=iris_targets,
            double_sided=False,
            embedded_png_bytes=bundle.iris_png,
        ),
        NodeSpec(
            name="eyes_cornea_mesh",
            part=cornea_base,
            base_color_hex=CORNEA_COLOR_HEX,
            roughness=0.03,
            metalness=0.0,
            morph_targets=cornea_targets,
            double_sided=False,
            base_color_alpha=0.14,
            alpha_mode="BLEND",
        ),
        NodeSpec(
            name="eyelids_mesh",
            part=eyelids_base,
            base_color_hex=EYELID_COLOR_HEX,
            roughness=0.54,
            metalness=0.0,
            morph_targets=eyelids_targets,
            extra_morph_targets={"morph_blink": (blink_dp, blink_dn, 0.0)},
            double_sided=True,
        ),
        NodeSpec(
            name="eyebrows_mesh",
            part=brows_base,
            base_color_hex=EYEBROW_COLOR_HEX,
            roughness=0.78,
            metalness=0.0,
            morph_targets=brows_targets,
            double_sided=False,
        ),
        NodeSpec(
            name="eyelashes_mesh",
            part=lashes_base,
            base_color_hex=EYELASH_COLOR_HEX,
            roughness=0.52,
            metalness=0.0,
            morph_targets=lashes_targets,
            double_sided=False,
        ),
    ]
    write_glb(assets_dir / "avatar_base.glb", avatar_nodes)

    # 2. 11 standard catalog GLB items & SVG thumbnails
    builders = {
        "hair_bob_01": lambda: (build_hair_bob(), None, True),
        "hair_long_01": lambda: (build_hair_long(), None, True),
        "top_blazer_01": lambda: (*build_top_blazer(), True),
        "top_knit_01": lambda: (*build_top_knit(), True),
        "bottom_slacks_01": lambda: (*build_bottom_slacks(), True),
        "bottom_skirt_01": lambda: (*build_bottom_skirt(), True),
        "shoes_loafer_01": lambda: (build_shoes_loafer(), None, False),
        "shoes_sneaker_01": lambda: (build_shoes_sneaker(), None, False),
        "acc_stud_01": lambda: (build_acc_stud(), None, False),
        "acc_necklace_01": lambda: (build_acc_necklace(), None, False),
        "acc_glasses_01": lambda: (build_acc_glasses(), None, False),
    }

    for item in CATALOG_ITEMS:
        item_id = item["id"]
        part, morph_targets, double_sided = builders[item_id]()
        node = NodeSpec(
            name=item_id,
            part=part,
            base_color_hex=item["color"],
            roughness=item["roughness"],
            metalness=item["metalness"],
            morph_targets=morph_targets,
            double_sided=double_sided,
        )
        write_glb(assets_dir / f"{item_id}.glb", [node])

        svg_text = build_thumbnail_svg(item)
        (thumbs_dir / f"{item_id}.svg").write_text(svg_text, encoding="utf-8")


# ---------------------------------------------------------------------------
# Strict GLB & SVG verification (--verify)
# ---------------------------------------------------------------------------

def _accessor_dtype(component_type: int) -> np.dtype:
    mapping = {
        5120: np.dtype("<i1"),
        5121: np.dtype("<u1"),
        5122: np.dtype("<i2"),
        5123: np.dtype("<u2"),
        5125: np.dtype("<u4"),
        5126: np.dtype("<f4"),
    }
    if component_type not in mapping:
        raise ValueError(f"Unsupported componentType: {component_type}")
    return mapping[component_type]


def _accessor_num_components(acc_type: str) -> int:
    mapping = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}
    if acc_type not in mapping:
        raise ValueError(f"Unsupported accessor type: {acc_type}")
    return mapping[acc_type]


def _read_accessor(doc: dict[str, Any], bin_data: bytes, acc_idx: int) -> np.ndarray:
    acc = doc["accessors"][acc_idx]
    bv = doc["bufferViews"][acc["bufferView"]]
    dtype = _accessor_dtype(acc["componentType"])
    n_comp = _accessor_num_components(acc["type"])
    count = int(acc["count"])
    offset = int(bv.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    n_bytes = count * n_comp * dtype.itemsize
    if offset % 4 != 0:
        raise ValueError(f"Accessor {acc_idx} byteOffset {offset} is not 4-byte aligned")
    if offset + n_bytes > len(bin_data):
        raise ValueError(f"Accessor {acc_idx} exceeds BIN chunk bounds")
    arr = np.frombuffer(bin_data, dtype=dtype, count=count * n_comp, offset=offset)
    return arr.reshape((count, n_comp)) if n_comp > 1 else arr


def verify_glb(path: Path, require_morphs: bool, require_nonzero_morphs: bool, is_avatar_base: bool = False) -> list[str]:
    errors: list[str] = []
    if not path.is_file():
        return [f"{path.name}: file missing"]

    raw = path.read_bytes()
    if len(raw) < 28:
        return [f"{path.name}: truncated file ({len(raw)} bytes)"]

    magic, version, total_length = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF":
        errors.append(f"{path.name}: invalid magic {magic!r}")
    if version != 2:
        errors.append(f"{path.name}: invalid glTF version {version}")
    if total_length != len(raw):
        errors.append(f"{path.name}: header length {total_length} != actual size {len(raw)}")

    # Chunk 0: JSON
    json_len, json_type = struct.unpack_from("<II", raw, 12)
    if json_type != 0x4E4F534A:
        errors.append(f"{path.name}: chunk 0 is not JSON (0x{json_type:08x})")
    if json_len % 4 != 0:
        errors.append(f"{path.name}: JSON chunk length {json_len} not 4-byte aligned")
    json_start = 20
    json_end = json_start + json_len
    if json_end > len(raw):
        return [f"{path.name}: JSON chunk overflows file"]
    doc = json.loads(raw[json_start:json_end].decode("utf-8"))

    # Chunk 1: BIN
    if json_end + 8 > len(raw):
        return [f"{path.name}: missing BIN chunk header"]
    bin_len, bin_type = struct.unpack_from("<II", raw, json_end)
    if bin_type != 0x004E4942:
        errors.append(f"{path.name}: chunk 1 is not BIN (0x{bin_type:08x})")
    if bin_len % 4 != 0:
        errors.append(f"{path.name}: BIN chunk length {bin_len} not 4-byte aligned")
    bin_start = json_end + 8
    bin_end = bin_start + bin_len
    if bin_end != len(raw):
        errors.append(f"{path.name}: BIN chunk end {bin_end} != file length {len(raw)}")
    bin_data = raw[bin_start:bin_end]

    # Check bufferViews alignment & bounds
    for i, bv in enumerate(doc.get("bufferViews", [])):
        off = bv.get("byteOffset", 0)
        length = bv["byteLength"]
        if off % 4 != 0:
            errors.append(f"{path.name}: bufferView[{i}] byteOffset {off} not 4-byte aligned")
        if off + length > len(bin_data):
            errors.append(f"{path.name}: bufferView[{i}] overflows BIN buffer")

    # Check all accessors
    for i, acc in enumerate(doc.get("accessors", [])):
        arr = _read_accessor(doc, bin_data, i)
        if np.issubdtype(arr.dtype, np.floating) and not np.all(np.isfinite(arr)):
            errors.append(f"{path.name}: accessor[{i}] contains NaN/Inf")

    # Check meshes & primitives
    meshes = doc.get("meshes", [])
    if not meshes:
        errors.append(f"{path.name}: no meshes present")

    mesh_by_name = {m.get("name"): m for m in meshes}
    if is_avatar_base:
        if len(raw) > MAX_AVATAR_BASE_BYTES:
            errors.append(f"{path.name}: file size {len(raw)} bytes exceeds 3 MB limit ({MAX_AVATAR_BASE_BYTES})")
        for req_name in REQUIRED_AVATAR_MESH_NAMES:
            if req_name not in mesh_by_name:
                errors.append(f"{path.name}: missing required realistic mesh '{req_name}'")
        for req_name in ("face_mesh", "head_back_mesh"):
            if req_name in mesh_by_name:
                prim0 = mesh_by_name[req_name]["primitives"][0]
                if "TEXCOORD_0" not in prim0.get("attributes", {}):
                    errors.append(f"{path.name}: {req_name} missing TEXCOORD_0 UV")
                else:
                    uvs = _read_accessor(doc, bin_data, prim0["attributes"]["TEXCOORD_0"])
                    if float(np.min(uvs)) < -1e-4 or float(np.max(uvs)) > 1.0 + 1e-4:
                        errors.append(f"{path.name}: {req_name} UV out of [0,1] range")
        # Ensure all non-skin eye/brow/lash/eyelid meshes carry safe tokens
        for m_name in mesh_by_name:
            if m_name in ("body_mesh", "face_mesh", "head_back_mesh"):
                continue
            low = str(m_name).lower()
            if not any(tok in low for tok in NON_SKIN_AVATAR_MESH_TOKENS):
                errors.append(f"{path.name}: non-skin mesh '{m_name}' lacks MaterialCustomizer exclusion token")
        # Verify eyelids_mesh carries non-zero morph_blink target
        if "eyelids_mesh" in mesh_by_name:
            el_m = mesh_by_name["eyelids_mesh"]
            el_names = el_m.get("extras", {}).get("targetNames", [])
            el_targets = el_m["primitives"][0].get("targets", [])
            if "morph_blink" not in el_names:
                errors.append(f"{path.name}: eyelids_mesh missing 'morph_blink' target")
            else:
                b_idx = el_names.index("morph_blink")
                dp_blink = _read_accessor(doc, bin_data, el_targets[b_idx]["POSITION"])
                if float(np.max(np.abs(dp_blink))) <= 1e-4:
                    errors.append(f"{path.name}: eyelids_mesh.morph_blink delta is zero")
        # Verify eyes_cornea_mesh uses BLEND transparency
        if "eyes_cornea_mesh" in mesh_by_name:
            c_mat_idx = mesh_by_name["eyes_cornea_mesh"]["primitives"][0].get("material")
            c_mat = doc["materials"][c_mat_idx] if c_mat_idx is not None else {}
            if c_mat.get("alphaMode") != "BLEND":
                errors.append(f"{path.name}: eyes_cornea_mesh material alphaMode should be 'BLEND'")
        # Verify eyes_iris_mesh embeds valid PNG texture
        if "eyes_iris_mesh" in mesh_by_name:
            i_mat_idx = mesh_by_name["eyes_iris_mesh"]["primitives"][0].get("material")
            i_mat = doc["materials"][i_mat_idx] if i_mat_idx is not None else {}
            if "baseColorTexture" not in i_mat.get("pbrMetallicRoughness", {}):
                errors.append(f"{path.name}: eyes_iris_mesh material missing embedded iris baseColorTexture")

    for m in meshes:
        m_name = m.get("name", "<unnamed>")
        for p_idx, prim in enumerate(m.get("primitives", [])):
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs or "NORMAL" not in attrs:
                errors.append(f"{path.name}:{m_name}[{p_idx}]: missing POSITION or NORMAL")
                continue

            pos_acc_idx = attrs["POSITION"]
            pos_acc = doc["accessors"][pos_acc_idx]
            if "min" not in pos_acc or "max" not in pos_acc:
                errors.append(f"{path.name}:{m_name}[{p_idx}]: POSITION accessor missing min/max")
            pos = _read_accessor(doc, bin_data, pos_acc_idx)
            nrm = _read_accessor(doc, bin_data, attrs["NORMAL"])
            if pos.shape[0] != nrm.shape[0]:
                errors.append(f"{path.name}:{m_name}[{p_idx}]: POSITION/NORMAL count mismatch")
            nrm_len = np.linalg.norm(nrm, axis=1)
            if not np.allclose(nrm_len, 1.0, atol=1e-3):
                errors.append(f"{path.name}:{m_name}[{p_idx}]: NORMAL vectors not unit length (min={nrm_len.min():.4f}, max={nrm_len.max():.4f})")

            if "indices" in prim:
                idx_arr = _read_accessor(doc, bin_data, prim["indices"])
                if int(np.max(idx_arr)) >= pos.shape[0]:
                    errors.append(f"{path.name}:{m_name}[{p_idx}]: indices exceed vertex count")

            should_check_morphs = require_morphs and (not is_avatar_base or m_name == "body_mesh")
            if should_check_morphs:
                target_names = m.get("extras", {}).get("targetNames", [])
                targets = prim.get("targets", [])
                for key in MORPH_TARGET_KEYS:
                    if key not in target_names:
                        errors.append(f"{path.name}:{m_name}: missing morph target name '{key}' in extras.targetNames")
                if len(targets) != len(MORPH_TARGET_KEYS):
                    errors.append(f"{path.name}:{m_name}: expected {len(MORPH_TARGET_KEYS)} targets, got {len(targets)}")
                else:
                    for t_idx, t_key in enumerate(target_names):
                        t_def = targets[t_idx]
                        if "POSITION" not in t_def or "NORMAL" not in t_def:
                            errors.append(f"{path.name}:{m_name}.{t_key}: target missing POSITION/NORMAL delta")
                            continue
                        t_pos_acc = doc["accessors"][t_def["POSITION"]]
                        if "min" not in t_pos_acc or "max" not in t_pos_acc:
                            errors.append(f"{path.name}:{m_name}.{t_key}: target POSITION missing min/max")
                        dp = _read_accessor(doc, bin_data, t_def["POSITION"])
                        if dp.shape != pos.shape:
                            errors.append(f"{path.name}:{m_name}.{t_key}: target POSITION shape mismatch")
                        if require_nonzero_morphs and float(np.max(np.abs(dp))) <= 1e-4:
                            errors.append(f"{path.name}:{m_name}.{t_key}: expected non-zero morph vertex delta")

    return errors


def verify_all(assets_dir: Path) -> tuple[bool, list[str]]:
    all_errors: list[str] = []
    # avatar_base.glb
    all_errors.extend(
        verify_glb(assets_dir / "avatar_base.glb", require_morphs=True, require_nonzero_morphs=True, is_avatar_base=True)
    )
    # 11 catalog GLBs + SVGs
    for item in CATALOG_ITEMS:
        item_id = item["id"]
        needs_morph = item_id in CLOTHING_MORPH_ITEMS
        all_errors.extend(
            verify_glb(assets_dir / f"{item_id}.glb", require_morphs=needs_morph, require_nonzero_morphs=needs_morph)
        )
        svg_path = assets_dir / "thumbnails" / f"{item_id}.svg"
        if not svg_path.is_file():
            all_errors.append(f"{svg_path.name}: SVG thumbnail missing")
        else:
            svg_text = svg_path.read_text(encoding="utf-8")
            if "<svg" not in svg_text or "</svg>" not in svg_text:
                all_errors.append(f"{svg_path.name}: invalid SVG content")

    return len(all_errors) == 0, all_errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate and verify dummy GLB & SVG assets for 3D Total Coordination MVP.")
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "frontend" / "public" / "assets",
        help="Target directory for generated GLB assets and thumbnails/ SVGs.",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify all 12 GLB files and 11 SVG thumbnails after generation (exit non-zero on failure).",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Skip generation and only verify existing assets.",
    )
    args = parser.parse_args()

    if not args.verify_only:
        generate_all(args.output_dir)
        print(f"Generated 12 GLB files and 11 SVG thumbnails under {args.output_dir}")

    if args.verify or args.verify_only:
        ok, errors = verify_all(args.output_dir)
        if not ok:
            print("VERIFICATION FAILED:", file=sys.stderr)
            for err in errors:
                print(f"  - {err}", file=sys.stderr)
            return 1
        print("VERIFICATION PASSED:")
        for glb_name in ["avatar_base.glb", *[f"{item['id']}.glb" for item in CATALOG_ITEMS]]:
            p = args.output_dir / glb_name
            size_kb = p.stat().st_size / 1024.0
            tag = " [5 MorphTargets]" if (glb_name == "avatar_base.glb" or p.stem in CLOTHING_MORPH_ITEMS) else ""
            print(f"  - {glb_name} ({size_kb:.1f} KB){tag}")
        print(f"  - thumbnails/*.svg ({len(CATALOG_ITEMS)} files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
