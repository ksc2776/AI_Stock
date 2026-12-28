"""카탈로그 및 코디 저장/조회/삭제 API 테스트."""

from __future__ import annotations

from uuid import uuid4

from fastapi.testclient import TestClient

EXPECTED_CATALOG_IDS = {
    "hair_bob_01",
    "hair_long_01",
    "top_blazer_01",
    "top_knit_01",
    "bottom_slacks_01",
    "bottom_skirt_01",
    "shoes_loafer_01",
    "shoes_sneaker_01",
    "acc_stud_01",
    "acc_necklace_01",
    "acc_glasses_01",
}


def _sample_outfit_state(name: str = "데일리 오피스 룩") -> dict[str, object]:
    return {
        "outfitName": name,
        "parts": {
            "hair": {"itemId": "hair_bob_01", "colorHex": "#2C1E1A", "roughness": 0.45},
            "top": {"itemId": "top_blazer_01", "colorHex": "#1F2937", "roughness": 0.75},
            "bottom": {"itemId": "bottom_slacks_01", "colorHex": "#374151", "roughness": 0.8},
            "shoes": {"itemId": "shoes_loafer_01", "colorHex": "#111827", "roughness": 0.35},
            "accessories": [
                {
                    "slot": "earring",
                    "itemId": "acc_stud_01",
                    "colorHex": "#D4AF37",
                    "roughness": 0.22,
                    "metalness": 0.9,
                }
            ],
        },
        "makeup": {
            "foundation": {"colorHex": "#E8C3A9", "opacity": 0.35},
            "lip": {"colorHex": "#C85A66", "opacity": 0.75, "gloss": 0.4},
            "blush": {"colorHex": "#E08B8B", "opacity": 0.4},
            "eyeshadow": {"colorHex": "#8C6258", "opacity": 0.55},
        },
    }


def test_catalog_returns_all_11_standard_items(client: TestClient) -> None:
    response = client.get("/api/v1/catalog")
    assert response.status_code == 200
    items = response.json()
    assert len(items) == 11
    assert {item["id"] for item in items} == EXPECTED_CATALOG_IDS

    morph_enabled_ids = {item["id"] for item in items if item["supportsMorphs"]}
    assert morph_enabled_ids == {
        "top_blazer_01",
        "top_knit_01",
        "bottom_slacks_01",
        "bottom_skirt_01",
    }


def test_catalog_category_filter(client: TestClient) -> None:
    top_res = client.get("/api/v1/catalog", params={"category": "top"})
    assert top_res.status_code == 200
    top_items = top_res.json()
    assert len(top_items) == 2
    assert all(item["category"] == "top" for item in top_items)

    acc_res = client.get("/api/v1/catalog", params={"category": "accessory"})
    assert acc_res.status_code == 200
    acc_items = acc_res.json()
    assert len(acc_items) == 3
    assert {item["slot"] for item in acc_items} == {"earring", "necklace", "glasses"}

    bad_res = client.get("/api/v1/catalog", params={"category": "invalid"})
    assert bad_res.status_code == 422


def test_outfits_crud_lifecycle(client: TestClient) -> None:
    user_id = str(uuid4())
    create_res = client.post(
        "/api/v1/outfits",
        json={
            "name": "주말 캐주얼 룩",
            "userId": user_id,
            "stateJson": _sample_outfit_state("주말 캐주얼 룩"),
        },
    )
    assert create_res.status_code == 201
    created = create_res.json()
    outfit_id = created["id"]
    assert created["name"] == "주말 캐주얼 룩"
    assert created["userId"] == user_id
    assert created["stateJson"]["parts"]["top"]["itemId"] == "top_blazer_01"

    list_res = client.get("/api/v1/outfits", params={"userId": user_id})
    assert list_res.status_code == 200
    listed = list_res.json()
    assert len(listed) == 1
    assert listed[0]["id"] == outfit_id

    del_res = client.delete(f"/api/v1/outfits/{outfit_id}")
    assert del_res.status_code == 204

    del_again = client.delete(f"/api/v1/outfits/{outfit_id}")
    assert del_again.status_code == 404

    list_after = client.get("/api/v1/outfits", params={"userId": user_id})
    assert list_after.status_code == 200
    assert list_after.json() == []


def test_outfits_omits_none_optional_pbr_fields_and_preserves_null_parts(
    client: TestClient,
) -> None:
    payload = _sample_outfit_state("옵셔널 필드 테스트")
    parts = payload["parts"]
    assert isinstance(parts, dict)
    parts["hair"] = None
    accessories = parts["accessories"]
    assert isinstance(accessories, list)
    accessories[0].pop("roughness", None)

    create_res = client.post(
        "/api/v1/outfits",
        json={"name": "옵셔널 필드 테스트", "stateJson": payload},
    )
    assert create_res.status_code == 201
    response_parts = create_res.json()["stateJson"]["parts"]

    assert "hair" in response_parts and response_parts["hair"] is None
    assert "metalness" not in response_parts["bottom"]
    assert "metalness" not in response_parts["shoes"]
    assert "roughness" not in response_parts["accessories"][0]

