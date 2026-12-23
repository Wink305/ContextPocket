package sample

type Point struct {
	X int
	Y int
}

func Add(a int, b int) int {
	return a + b
}

func Sum(p Point) int {
	return Add(p.X, p.Y)
}
