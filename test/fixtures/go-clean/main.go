// Synthetic clean Go fixture for slopcheck-action tests.
package main

import "fmt"

func Greet(name string) string {
	return "hello " + name
}

func Add(a, b int) int {
	return a + b
}

func main() {
	fmt.Println(Greet("world"))
}
