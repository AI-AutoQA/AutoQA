terraform {
  required_version = ">= 1.7"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.0"
    }
  }

  # 팀 협업 시 S3 원격 상태 저장 활성화 권장
  # backend "s3" {
  #   bucket  = "autoqa-tfstate"
  #   key     = "main/terraform.tfstate"
  #   region  = "ap-northeast-2"
  #   encrypt = true
  # }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  # 모든 리소스에 공통 태그 자동 부착
  default_tags {
    tags = {
      Project     = "autoqa"
      Environment = var.env
      ManagedBy   = "terraform"
    }
  }
}

provider "random" {}
