
require("dotenv").config({ quiet: true });

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient } = require("@aws-sdk/lib-dynamodb");
const { S3Client } = require("@aws-sdk/client-s3");
const {
  CognitoIdentityProviderClient,
} = require("@aws-sdk/client-cognito-identity-provider");

const region = process.env.AWS_REGION || "ap-southeast-2";

const dynamoDBClient = new DynamoDBClient({ region });

const documentClient = DynamoDBDocumentClient.from(dynamoDBClient);

const s3Client = new S3Client({ region });

const cognitoClient = new CognitoIdentityProviderClient({ region });

module.exports = {
  dynamoDBClient,
  documentClient,
  s3Client,
  cognitoClient,
};



