from gcp import chunked


def test_chunked_empty_input():
    result = list(chunked([]))
    assert result == []


def test_chunked_fewer_than_size():
    result = list(chunked([1, 2, 3], size=10))
    assert result == [[1, 2, 3]]


def test_chunked_exactly_size():
    result = list(chunked([1, 2, 3], size=3))
    assert result == [[1, 2, 3]]


def test_chunked_size_plus_one():
    result = list(chunked([1, 2, 3, 4], size=3))
    assert result == [[1, 2, 3], [4]]


def test_chunked_default_size_is_450():
    items = list(range(901))
    result = list(chunked(items))
    assert len(result) == 3
    assert len(result[0]) == 450
    assert len(result[1]) == 450
    assert len(result[2]) == 1
