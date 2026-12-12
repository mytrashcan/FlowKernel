package main

import (
	"fmt"
	"os"
	"time"
)

func run(args []string) int {
	if len(args) != 1 {
		return 2
	}
	switch args[0] {
	case "success":
		fmt.Println("Processed 3 records")
		return 0
	case "failure":
		fmt.Println("Record 2 has no identifier")
		return 1
	case "slow":
		time.Sleep(5 * time.Second)
		fmt.Println("Finished after 5 seconds")
		return 0
	default:
		return 2
	}
}

func main() { os.Exit(run(os.Args[1:])) }
